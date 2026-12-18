#!/usr/bin/env python3
"""task-breakdown 補助スクリプト: 分解済みタスク（JSON）を検証し Issue 形式で出力する。"""

from __future__ import annotations

import argparse
import json
import shlex
import sys
from abc import ABC, abstractmethod
from collections import Counter, deque
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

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
