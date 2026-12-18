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
