---
name: task-breakdown
description: 大きなタスクをサブタスクに分解し、検証した上で Issue 化する（Markdown または gh コマンドとして出力）。「タスク分解して」「Issue に切って」「/task-breakdown」で使用。
metadata:
  version: "1.0.0"
---

# task-breakdown

## 概要
大きなタスク（エピック）を、1 Issue = 1 PR で完結する粒度のサブタスクに分解する。分解そのもの（何をどの順で作るか）は Claude が要件とコードベースから行い、その結果を JSON で受け取ったスクリプトが **粒度・受け入れ条件・依存関係の循環** を検証してから Issue 形式に出力する。

## 使うタイミング
- 新機能の着手前、見積もり、スプリント計画
- `/task-breakdown <タスクの説明 or 要件ファイル>`

## 手順
1. 要件を読み、不明点（スコープ外、非機能要件、期限）があれば先にユーザーへ確認する。
2. Claude が関連コードを調べ、以下の方針で分解して `tasks.json` を作る。
   - 葉タスクは 1 日（8h）以内、レビュー可能な単位
   - 各タスクに **完了条件（受け入れ条件）** を 1 つ以上
   - 依存関係は `depends_on` に ID で記述（DB → API → UI の順など）
3. 下記スクリプトを `scripts/task_breakdown.py` として実行し、検証エラーがあれば分解をやり直す。
4. 出力（Markdown か `gh issue create` コマンド）をユーザーに提示する。**Issue の作成はユーザーの確認後**に行う。

入力 JSON の形式:
```json
{
  "id": "EPIC", "title": "注文履歴の CSV 出力", "estimate_h": 0,
  "acceptance": ["期間指定で CSV をダウンロードできる"],
  "children": [
    {"id": "T1", "title": "注文履歴取得クエリに期間条件を追加", "estimate_h": 4,
     "acceptance": ["期間外の注文が含まれない"], "labels": ["backend"]},
    {"id": "T2", "title": "CSV エクスポート API", "estimate_h": 6, "depends_on": ["T1"],
     "acceptance": ["Content-Type が text/csv", "10 万件で 5 秒以内"]}
  ]
}
```

## 設計（OOP）
```mermaid
classDiagram
    class Task {+id +title +estimate_h +acceptance +depends_on +labels +children +is_leaf +total_estimate() +walk() +from_dict(d)$}
    Task o-- Task : children
    class TaskRule {<<abstract>> +validate(root) list~str~}
    TaskRule <|-- LeafSizeRule
    TaskRule <|-- AcceptanceCriteriaRule
    TaskRule <|-- UniqueIdRule
    TaskRule <|-- DependencyRule
    TaskValidator o-- TaskRule
    class IssueRenderer {<<abstract>> +render(root) str}
    IssueRenderer <|-- MarkdownIssueRenderer
    IssueRenderer <|-- GhCliRenderer
```
- **Composite パターン**: エピックとサブタスクを同じ `Task` 型で表現し、見積もり合計や走査を再帰で統一的に扱う。
- 依存関係の循環はトポロジカルソート（Kahn 法）で検出し、同時に **着手順** を算出する。
- 出力形式は **Strategy**（`IssueRenderer`）で切り替える。

## 実装（補助スクリプト: scripts/task_breakdown.py）
```python
#!/usr/bin/env python3
"""task-breakdown 補助スクリプト: 分解済みタスク（JSON）を検証し Issue 形式で出力する。"""

from __future__ import annotations

import argparse
import json
import shlex
import sys
from abc import ABC, abstractmethod
from collections import Counter, deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterator

__version__ = "1.0.0"


@dataclass
class Task:
    id: str
    title: str
    estimate_h: float = 0
    acceptance: list[str] = field(default_factory=list)
    depends_on: list[str] = field(default_factory=list)
    labels: list[str] = field(default_factory=list)
    children: list[Task] = field(default_factory=list)

    @classmethod
    def from_dict(cls, d: dict[str, Any]) -> Task:
        return cls(
            id=str(d["id"]),
            title=d["title"],
            estimate_h=float(d.get("estimate_h", 0)),
            acceptance=list(d.get("acceptance", [])),
            depends_on=[str(x) for x in d.get("depends_on", [])],
            labels=list(d.get("labels", [])),
            children=[cls.from_dict(c) for c in d.get("children", [])],
        )

    @property
    def is_leaf(self) -> bool:
        return not self.children

    def walk(self) -> Iterator[Task]:
        yield self
        for child in self.children:
            yield from child.walk()

    def leaves(self) -> list[Task]:
        return [t for t in self.walk() if t.is_leaf]

    def total_estimate(self) -> float:
        return self.estimate_h if self.is_leaf else sum(c.total_estimate() for c in self.children)


class TaskRule(ABC):
    @abstractmethod
    def validate(self, root: Task) -> list[str]: ...


class UniqueIdRule(TaskRule):
    def validate(self, root: Task) -> list[str]:
        dup = [i for i, n in Counter(t.id for t in root.walk()).items() if n > 1]
        return [f"ID が重複: {', '.join(dup)}"] if dup else []


class LeafSizeRule(TaskRule):
    def __init__(self, max_hours: float = 8) -> None:
        self.max_hours = max_hours

    def validate(self, root: Task) -> list[str]:
        errors = []
        for t in root.leaves():
            if t.estimate_h <= 0:
                errors.append(f"{t.id}: 見積もりが未設定")
            elif t.estimate_h > self.max_hours:
                errors.append(
                    f"{t.id}: 見積もり {t.estimate_h}h が上限 {self.max_hours}h を超過。さらに分解する"
                )
        return errors


class AcceptanceCriteriaRule(TaskRule):
    def validate(self, root: Task) -> list[str]:
        return [f"{t.id}: 完了条件（acceptance）がない" for t in root.leaves() if not t.acceptance]


class DependencyRule(TaskRule):
    """未知の依存先と循環依存を検出する。正常時は着手順を order に保持する。"""

    def __init__(self) -> None:
        self.order: list[str] = []

    def validate(self, root: Task) -> list[str]:
        leaves = {t.id: t for t in root.leaves()}
        errors = [
            f"{t.id}: 依存先 {d} が存在しない（葉タスクのみ指定可）"
            for t in leaves.values()
            for d in t.depends_on
            if d not in leaves
        ]
        if errors:
            return errors
        indegree = {i: len(t.depends_on) for i, t in leaves.items()}
        dependents: dict[str, list[str]] = {i: [] for i in leaves}
        for t in leaves.values():
            for d in t.depends_on:
                dependents[d].append(t.id)
        queue = deque(i for i, n in indegree.items() if n == 0)
        order = []
        while queue:
            current = queue.popleft()
            order.append(current)
            for nxt in dependents[current]:
                indegree[nxt] -= 1
                if indegree[nxt] == 0:
                    queue.append(nxt)
        if len(order) != len(leaves):
            cyclic = sorted(set(leaves) - set(order))
            return [f"循環依存: {', '.join(cyclic)}"]
        self.order = order
        return []


class TaskValidator:
    def __init__(self, rules: list[TaskRule]) -> None:
        self.rules = rules

    def validate(self, root: Task) -> list[str]:
        return [e for r in self.rules for e in r.validate(root)]


class IssueRenderer(ABC):
    @abstractmethod
    def render(self, root: Task, order: list[str]) -> str: ...

    @staticmethod
    def body(task: Task, root: Task) -> str:
        lines = [f"親タスク: {root.title}", "", "## 完了条件"] + [
            f"- [ ] {a}" for a in task.acceptance
        ]
        if task.depends_on:
            lines += ["", "## 依存", *[f"- {d}" for d in task.depends_on]]
        lines += ["", f"見積もり: {task.estimate_h:g}h"]
        return "\n".join(lines)


class MarkdownIssueRenderer(IssueRenderer):
    def render(self, root: Task, order: list[str]) -> str:
        by_id = {t.id: t for t in root.leaves()}
        out = [
            f"# {root.title}",
            "",
            f"合計見積もり: {root.total_estimate():g}h / サブタスク {len(by_id)} 件",
            "",
            "## 着手順",
            " → ".join(order),
        ]
        for n, tid in enumerate(order, 1):
            t = by_id[tid]
            labels = f" `{'` `'.join(t.labels)}`" if t.labels else ""
            out += ["", f"### {n}. [{t.id}] {t.title}{labels}", "", self.body(t, root)]
        return "\n".join(out)


class GhCliRenderer(IssueRenderer):
    """`gh issue create` コマンドを出力する（実行はしない）。"""

    def render(self, root: Task, order: list[str]) -> str:
        by_id = {t.id: t for t in root.leaves()}
        cmds = ["# 内容を確認してから実行してください", "set -euo pipefail"]
        for tid in order:
            t = by_id[tid]
            label_args = "".join(f" --label {shlex.quote(l)}" for l in t.labels)
            cmds.append(
                f"gh issue create --title {shlex.quote(f'[{t.id}] {t.title}')} "
                f"--body {shlex.quote(self.body(t, root))}{label_args}"
            )
        return "\n".join(cmds)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tasks", type=Path, help="分解済みタスクの JSON")
    parser.add_argument("--format", choices=["markdown", "gh"], default="markdown")
    parser.add_argument("--max-hours", type=float, default=8)
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    try:
        root = Task.from_dict(json.loads(args.tasks.read_text(encoding="utf-8")))
    except (json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
        print(f"入力 JSON が不正です: {exc}", file=sys.stderr)
        return 2
    dependency_rule = DependencyRule()
    errors = TaskValidator(
        [UniqueIdRule(), LeafSizeRule(args.max_hours), AcceptanceCriteriaRule(), dependency_rule]
    ).validate(root)
    if errors:
        print("## 検証エラー（分解をやり直してください）", file=sys.stderr)
        print("\n".join(f"- {e}" for e in errors), file=sys.stderr)
        return 1
    renderer: IssueRenderer = GhCliRenderer() if args.format == "gh" else MarkdownIssueRenderer()
    print(renderer.render(root, dependency_rule.order))
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## 出力フォーマット
- `--format markdown`: エピック概要、合計見積もり、着手順、各サブタスク（完了条件チェックリスト・依存・見積もり）
- `--format gh`: `gh issue create` コマンド列（実行前にユーザーが確認）

## 制約・注意
- 見積もりは Claude の推定値であり、チームの実績値で補正が必要。
- 依存は葉タスク間のみ指定可能（エピック単位の依存は v1.0.0 非対応）。
- Issue 作成は外部への書き込み。ユーザーの明示的な確認なしに実行しない。

## バージョン管理（SemVer）
- MAJOR: 入力 JSON スキーマ・出力形式の非互換変更
- MINOR: ルール・出力形式（Jira 等）の追加
- PATCH: 検証ロジックの修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
