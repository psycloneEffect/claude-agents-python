#!/usr/bin/env python3
"""rollback-guide 補助スクリプト: デプロイ方式を検出してロールバック手順書を生成する。"""

from __future__ import annotations

import argparse
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path

__version__ = "1.0.0"
FENCE = "`" * 3  # Markdown のコードフェンス（本ファイルのフェンスを壊さないよう文字列で生成）


@dataclass(frozen=True)
class Step:
    title: str
    command: str | None = None
    note: str | None = None


class RollbackStrategy(ABC):
    label: str

    @abstractmethod
    def detect(self, root: Path) -> bool: ...

    @abstractmethod
    def steps(self, version: str) -> list[Step]: ...


class KubernetesStrategy(RollbackStrategy):
    label = "Kubernetes"

    def detect(self, root: Path) -> bool:
        return any(
            (root / d).exists()
            for d in ("k8s", "kubernetes", "helm", "charts", "kustomization.yaml")
        )

    def steps(self, version: str) -> list[Step]:
        return [
            Step(
                "リビジョン履歴を確認",
                "kubectl rollout history deployment/<deployment> -n <namespace>",
            ),
            Step(
                "直前のリビジョンへ戻す",
                "kubectl rollout undo deployment/<deployment> -n <namespace>",
                f"特定リビジョンへは --to-revision=<rev>。Helm 管理なら helm rollback <release> <rev>（戻し先: {version}）",
            ),
            Step(
                "ロールアウト完了を待つ",
                "kubectl rollout status deployment/<deployment> -n <namespace> --timeout=5m",
            ),
            Step(
                "稼働イメージを確認",
                "kubectl get deployment/<deployment> -n <namespace> -o jsonpath='{.spec.template.spec.containers[*].image}'",
                "GitOps（Argo CD 等）運用の場合、クラスタ直接変更は同期で巻き戻される。Git 側を revert する",
            ),
        ]


class ComposeStrategy(RollbackStrategy):
    label = "Docker Compose"

    def detect(self, root: Path) -> bool:
        return any(root.glob("docker-compose*.yml")) or any(root.glob("compose*.y*ml"))

    def steps(self, version: str) -> list[Step]:
        return [
            Step(
                "戻し先イメージタグを指定",
                f"export IMAGE_TAG={version}",
                "compose ファイルがタグを変数参照している前提",
            ),
            Step("イメージ取得", "docker compose pull"),
            Step("再作成して起動", "docker compose up -d --no-build"),
            Step("状態確認", "docker compose ps && docker compose logs --tail=100"),
        ]


class GitTagStrategy(RollbackStrategy):
    label = "Git タグ + サーバー"

    def detect(self, root: Path) -> bool:
        return (root / ".git").exists()

    def steps(self, version: str) -> list[Step]:
        return [
            Step("戻し先タグを確認", f"git fetch --tags && git rev-parse {version}"),
            Step(
                "戻し先をデプロイ",
                f"<デプロイコマンド> --ref {version}",
                "CI/CD のデプロイジョブを戻し先タグで再実行するのが望ましい（手作業のビルドを避ける）",
            ),
            Step(
                "恒久対応",
                "git revert <問題のコミット>",
                "main を revert して次回デプロイで再発しないようにする",
            ),
        ]


class MigrationRollback(ABC):
    label: str

    @abstractmethod
    def detect(self, root: Path) -> bool: ...

    @abstractmethod
    def steps(self) -> list[Step]: ...


class AlembicRollback(MigrationRollback):
    label = "Alembic"

    def detect(self, root: Path) -> bool:
        return (root / "alembic.ini").exists()

    def steps(self) -> list[Step]:
        return [
            Step("現在のリビジョン確認", "alembic current"),
            Step(
                "1 つ前へダウングレード",
                "alembic downgrade -1",
                "downgrade() が実装済みか事前に確認",
            ),
        ]


class RailsRollback(MigrationRollback):
    label = "Rails"

    def detect(self, root: Path) -> bool:
        return (root / "db" / "migrate").exists()

    def steps(self) -> list[Step]:
        return [
            Step("マイグレーション状態確認", "bin/rails db:migrate:status"),
            Step(
                "ロールバック",
                "bin/rails db:rollback STEP=<n>",
                "irreversible なマイグレーションは不可",
            ),
        ]


class PrismaRollback(MigrationRollback):
    label = "Prisma"

    def detect(self, root: Path) -> bool:
        return (root / "prisma" / "migrations").exists()

    def steps(self) -> list[Step]:
        return [
            Step(
                "前方修正（ロールフォワード）を検討",
                None,
                "Prisma Migrate は自動のダウンマイグレーションを持たない。逆 SQL を用意して適用後、"
                "`prisma migrate resolve --rolled-back <migration>` で履歴を整合させる",
            )
        ]


@dataclass(frozen=True)
class RollbackContext:
    version: str
    strategy: RollbackStrategy | None
    migration: MigrationRollback | None

    @classmethod
    def detect(
        cls,
        root: Path,
        version: str,
        strategies: list[RollbackStrategy],
        migrations: list[MigrationRollback],
    ) -> RollbackContext:
        return cls(
            version,
            next((s for s in strategies if s.detect(root)), None),
            next((m for m in migrations if m.detect(root)), None),
        )


class RunbookRenderer:
    def render(self, ctx: RollbackContext) -> str:
        out = [
            f"# ロールバック手順書（戻し先: {ctx.version}）",
            "",
            f"- デプロイ方式: {ctx.strategy.label if ctx.strategy else '不明（要確認）'}",
            f"- マイグレーション: {ctx.migration.label if ctx.migration else 'なし / 不明'}",
            "",
            "## 0. 判断基準",
            "- [ ] エラーレート / レイテンシが閾値を超えている（閾値: <記入>）",
            "- [ ] ロールフォワード（修正版デプロイ）より早く安全に戻せる",
            "- [ ] 判断者: <記入>　実行者: <記入>　連絡先: <記入>",
        ]
        sections = []
        if ctx.migration:
            sections.append(
                ("DB の切り戻し（アプリより先か後かを差分から判断）", ctx.migration.steps())
            )
        if ctx.strategy:
            sections.append(("アプリケーションの切り戻し", ctx.strategy.steps(ctx.version)))
        sections.append(
            (
                "確認",
                [
                    Step("主要導線のスモークテスト"),
                    Step("エラーレートが平常値に戻ったことを確認"),
                    Step("関係者へ完了連絡し、ポストモーテムを起票"),
                ],
            )
        )
        for n, (title, steps) in enumerate(sections, 1):
            out += ["", f"## {n}. {title}"]
            for s in steps:
                out.append(f"- [ ] {s.title}")
                if s.command:
                    out.append(f"  {FENCE}sh\n  {s.command}\n  {FENCE}")
                if s.note:
                    out.append(f"  > {s.note}")
        return "\n".join(out)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument("--to", dest="target", default="<戻し先バージョン>")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    ctx = RollbackContext.detect(
        args.repo,
        args.target,
        [KubernetesStrategy(), ComposeStrategy(), GitTagStrategy()],
        [AlembicRollback(), RailsRollback(), PrismaRollback()],
    )
    print(RunbookRenderer().render(ctx))
    return 0


if __name__ == "__main__":
    sys.exit(main())
