---
name: rollback-guide
description: 障害発生時のロールバック手順（ランブック）を生成する。「ロールバック手順」「切り戻し」「/rollback-guide」で使用。
metadata:
  version: "1.0.0"
---

# rollback-guide

## 概要
リポジトリのデプロイ方式（Kubernetes / Docker Compose / Git タグ + サーバー）と DB マイグレーションツールを検出し、切り戻しのランブックを生成する。障害時に迷わないよう、判断基準 → 実行コマンド → 確認手順を 1 本の手順書にまとめる。**コマンドは生成するのみで、Claude は実行しない。**

## 使うタイミング
- リリース前のランブック準備（推奨）、障害発生中の手順確認
- `/rollback-guide [--to <戻し先バージョン>]`

## 手順
1. 下記スクリプトを `scripts/rollback_guide.py` として実行し、ランブックの骨組みを生成する。
2. Claude がプレースホルダ（`<namespace>` `<deployment>` など）を、リポジトリのマニフェストや CI 設定から埋める。不明なものは推測せず残す。
3. DB マイグレーションを含むリリースでは、**コードだけ戻すと新スキーマと旧コードの不整合が起きないか** を差分から判定し、明記する。
4. 障害対応中に呼ばれた場合は、まず「ロールバックすべきか（ロールフォワードで直せるか）」の判断材料を簡潔に示す。

## 設計（OOP）
```mermaid
classDiagram
    class RollbackContext {+version +strategy +migration +detect(root, version)$}
    class RollbackStrategy {<<abstract>> +detect(root) bool +steps(version) list~Step~}
    RollbackStrategy <|-- KubernetesStrategy
    RollbackStrategy <|-- ComposeStrategy
    RollbackStrategy <|-- GitTagStrategy
    class MigrationRollback {<<abstract>> +detect(root) bool +steps() list~Step~}
    MigrationRollback <|-- AlembicRollback
    MigrationRollback <|-- RailsRollback
    MigrationRollback <|-- PrismaRollback
    RollbackContext --> RollbackStrategy
    RollbackContext --> MigrationRollback
    RunbookRenderer --> RollbackContext
```
- デプロイ方式とマイグレーションツールを独立した **Strategy** 階層とし、組み合わせで手順を構成する。
- 検出は優先順位付きリストで最初に一致したものを採用（**Chain of Responsibility**）。

## 実装（補助スクリプト: scripts/rollback_guide.py）
```python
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
```

## 出力フォーマット
- `docs/runbooks/rollback-<version>.md` として保存できる Markdown 手順書（判断基準 → DB → アプリ → 確認）

## 制約・注意
- 生成コマンドは本番環境に影響する。**Claude は実行せず、ユーザーが内容を確認して実行する。**
- マイグレーションとアプリを戻す順序は変更内容次第（カラム追加のみなら通常アプリ先、削除・リネームを伴う場合は要検討）。機械的に決めない。
- 検出は優先順位順で最初の一致のみ。複数方式の併用は Claude が補足する。

## バージョン管理（SemVer）
- MAJOR: 手順書構成の非互換変更
- MINOR: デプロイ方式・マイグレーションツールの追加
- PATCH: コマンド・文言の修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
