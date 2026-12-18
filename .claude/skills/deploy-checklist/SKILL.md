---
name: deploy-checklist
description: 本番デプロイ前の確認項目をチェックリスト形式で提示する。チームの過去の障害事例を反映する。「デプロイ前チェック」「/deploy-checklist」で使用。
metadata:
  version: "1.0.0"
---

# deploy-checklist

## 概要
共通の確認項目に、リポジトリの構成（DB マイグレーション、コンテナ、環境変数、フィーチャーフラグ等）から自動で項目を追加し、さらに **チームの過去の障害事例（`incidents.md`）** を反映したデプロイ前チェックリストを生成する。網羅的な汎用リストより、自チームの経験が詰まった項目を優先する。

## 使うタイミング
- 本番リリース前、リリース判定会議の準備
- `/deploy-checklist [--base main]`

## 手順
1. スキルフォルダの `incidents.md` を読む（なければ作成を提案）。書式:
   ```markdown
   - [migration] 大規模テーブルへの ALTER でロック待ちが発生 → 事前に行数とロック方式を確認する
   - [env] 本番の環境変数追加漏れで起動失敗 → 新規キーが本番に登録済みか確認する
   ```
2. 下記スクリプトを `scripts/deploy_checklist.py` として実行し、チェックリストを生成する。
3. Claude が今回の差分（`git diff <base>`）を読み、変更内容固有のリスク項目を追加する。
4. 各項目に担当者・確認結果を記入できる形で提示する。**Claude 自身はデプロイを実行しない。**
5. デプロイ後に新たな障害があれば `incidents.md` への追記を提案する（スキルを育てる）。

## 設計（OOP）
```mermaid
classDiagram
    class ChecklistItem {+text +phase +source}
    class RepoFacts {+has_migrations +has_container +has_env_example +has_feature_flags +detect(root)$}
    class ItemProvider {<<abstract>> +provide(RepoFacts) list~ChecklistItem~}
    ItemProvider <|-- BaselineProvider
    ItemProvider <|-- MigrationProvider
    ItemProvider <|-- ContainerProvider
    ItemProvider <|-- EnvProvider
    ItemProvider <|-- IncidentHistoryProvider
    ChecklistComposer o-- ItemProvider
    ChecklistComposer --> MarkdownChecklistRenderer
```
- **Composite 的な合成**: 複数の `ItemProvider` の出力を `ChecklistComposer` がフェーズ順に統合し、重複を除く。
- `IncidentHistoryProvider` はサポートファイルを読む Provider。過去事例のタグとリポジトリの特徴が一致するものだけ採用する。

## 実装（補助スクリプト: scripts/deploy_checklist.py）
```python
#!/usr/bin/env python3
"""deploy-checklist 補助スクリプト: リポジトリ構成と過去障害からデプロイ前チェックリストを生成する。"""

from __future__ import annotations

import argparse
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from enum import IntEnum
from pathlib import Path

__version__ = "1.0.0"


class Phase(IntEnum):
    BEFORE = 1
    DURING = 2
    AFTER = 3

    @property
    def label(self) -> str:
        return {1: "デプロイ前", 2: "デプロイ中", 3: "デプロイ後"}[self.value]


@dataclass(frozen=True)
class ChecklistItem:
    text: str
    phase: Phase
    source: str


@dataclass(frozen=True)
class RepoFacts:
    has_migrations: bool
    has_container: bool
    has_env_example: bool
    has_feature_flags: bool

    @classmethod
    def detect(cls, root: Path) -> RepoFacts:
        def exists(*globs: str) -> bool:
            return any(next(root.glob(g), None) for g in globs)

        return cls(
            has_migrations=exists(
                "**/migrations/*", "**/alembic/versions/*", "db/migrate/*", "prisma/migrations/*"
            ),
            has_container=exists(
                "Dockerfile",
                "**/Dockerfile",
                "docker-compose*.yml",
                "compose*.yaml",
                "k8s/*",
                "helm/*",
            ),
            has_env_example=exists(".env.example", ".env.sample"),
            has_feature_flags=exists("**/feature_flags*", "**/featureFlags*", "**/flags.*"),
        )

    def tags(self) -> set[str]:
        tags = {"general"}
        tags |= {"migration"} if self.has_migrations else set()
        tags |= {"container"} if self.has_container else set()
        tags |= {"env"} if self.has_env_example else set()
        tags |= {"flag"} if self.has_feature_flags else set()
        return tags


class ItemProvider(ABC):
    name: str

    @abstractmethod
    def provide(self, facts: RepoFacts) -> list[ChecklistItem]: ...

    def _items(self, phase: Phase, *texts: str) -> list[ChecklistItem]:
        return [ChecklistItem(t, phase, self.name) for t in texts]


class BaselineProvider(ItemProvider):
    name = "共通"

    def provide(self, facts: RepoFacts) -> list[ChecklistItem]:
        return (
            self._items(
                Phase.BEFORE,
                "CI（テスト・Lint・ビルド）が対象コミットで成功している",
                "リリース対象の差分とチケットが一致している（意図しない変更が混入していない）",
                "ロールバック手順と判断基準（誰が・何を見て判断するか）が決まっている",
                "デプロイ時間帯と関係者への周知が済んでいる",
            )
            + self._items(Phase.DURING, "エラーレート・レイテンシのダッシュボードを監視している")
            + self._items(
                Phase.AFTER,
                "主要導線のスモークテストを実施した",
                "エラーログに新規の例外が出ていない（目安: デプロイ後 15〜30 分）",
            )
        )


class MigrationProvider(ItemProvider):
    name = "DB マイグレーション"

    def provide(self, facts: RepoFacts) -> list[ChecklistItem]:
        if not facts.has_migrations:
            return []
        return self._items(
            Phase.BEFORE,
            "マイグレーションが旧バージョンのアプリと互換（expand → contract の順序）",
            "大規模テーブルへの変更はロック方式と所要時間を本番相当データで確認済み",
            "ダウンマイグレーション、またはロールフォワード方針が決まっている",
            "本番 DB のバックアップ / スナップショット取得を確認した",
        )


class ContainerProvider(ItemProvider):
    name = "コンテナ"

    def provide(self, facts: RepoFacts) -> list[ChecklistItem]:
        if not facts.has_container:
            return []
        return self._items(
            Phase.BEFORE,
            "デプロイするイメージのタグ / ダイジェストが CI 成果物と一致している",
            "リソース上限（CPU/メモリ）とヘルスチェック設定を確認した",
        ) + self._items(Phase.DURING, "ローリング更新中に新旧 Pod/コンテナが混在しても問題ない")


class EnvProvider(ItemProvider):
    name = "環境変数"

    def provide(self, facts: RepoFacts) -> list[ChecklistItem]:
        if not facts.has_env_example:
            return []
        return self._items(
            Phase.BEFORE,
            "`.env.example` の新規キーが本番の設定（Secret 等）に登録済み（env-check で確認）",
        )


class IncidentHistoryProvider(ItemProvider):
    name = "過去の障害事例"
    _LINE = re.compile(r"^\s*[-*]\s*\[(?P<tag>[\w-]+)\]\s*(?P<text>.+)$")

    def __init__(self, path: Path) -> None:
        self.path = path

    def provide(self, facts: RepoFacts) -> list[ChecklistItem]:
        if not self.path.exists():
            return []
        tags, items = facts.tags(), []
        for line in self.path.read_text(encoding="utf-8").splitlines():
            m = self._LINE.match(line)
            if m and m["tag"] in tags | {"always"}:
                items.append(
                    ChecklistItem(
                        f"⚠ {m['text'].strip()}", Phase.BEFORE, f"{self.name}[{m['tag']}]"
                    )
                )
        return items


class ChecklistComposer:
    def __init__(self, providers: list[ItemProvider]) -> None:
        self.providers = providers

    def compose(self, facts: RepoFacts) -> list[ChecklistItem]:
        seen, out = set(), []
        for p in self.providers:
            for item in p.provide(facts):
                if item.text not in seen:
                    seen.add(item.text)
                    out.append(item)
        return sorted(out, key=lambda i: i.phase)  # 安定ソートで Provider 順を維持


class MarkdownChecklistRenderer:
    def render(self, items: list[ChecklistItem]) -> str:
        lines = ["# デプロイ前チェックリスト"]
        for phase in Phase:
            group = [i for i in items if i.phase is phase]
            if group:
                lines += ["", f"## {phase.label}"] + [
                    f"- [ ] {i.text} _（{i.source}）_" for i in group
                ]
        return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument(
        "--incidents", type=Path, default=Path(__file__).resolve().parent.parent / "incidents.md"
    )
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    facts = RepoFacts.detect(args.repo)
    composer = ChecklistComposer(
        [
            BaselineProvider(),
            MigrationProvider(),
            ContainerProvider(),
            EnvProvider(),
            IncidentHistoryProvider(args.incidents),
        ]
    )
    print(MarkdownChecklistRenderer().render(composer.compose(facts)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## 出力フォーマット
```markdown
# デプロイ前チェックリスト（<リリース名>）
## デプロイ前
- [ ] 項目 _（出典）_
## デプロイ中
## デプロイ後
## 今回の変更固有のリスク（Claude 追加分）
```

## 制約・注意
- 汎用項目だけでは価値が低い。`incidents.md` の整備を強く推奨する。
- `**/` を含む glob は大規模リポジトリで時間がかかる場合がある。
- チェックリストの完了判定は人が行う。

## バージョン管理（SemVer）
- MAJOR: `incidents.md` 書式・出力形式の非互換変更
- MINOR: Provider の追加
- PATCH: 項目文言・検出パターンの修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
