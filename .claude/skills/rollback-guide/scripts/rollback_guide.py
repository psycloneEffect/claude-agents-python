#!/usr/bin/env python3
"""rollback-guide helper script: detects the deployment method and generates a rollback runbook."""

from __future__ import annotations

import argparse
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path

__version__ = "1.0.0"
FENCE = "`" * 3  # Markdown code fence (built as a string so that it doesn't break this file's own fences)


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
                "Check the revision history",
                "kubectl rollout history deployment/<deployment> -n <namespace>",
            ),
            Step(
                "Roll back to the previous revision",
                "kubectl rollout undo deployment/<deployment> -n <namespace>",
                f"For a specific revision use --to-revision=<rev>. If managed by Helm, use helm rollback <release> <rev> (roll back to: {version})",
            ),
            Step(
                "Wait for the rollout to finish",
                "kubectl rollout status deployment/<deployment> -n <namespace> --timeout=5m",
            ),
            Step(
                "Check the running image",
                "kubectl get deployment/<deployment> -n <namespace> -o jsonpath='{.spec.template.spec.containers[*].image}'",
                "With GitOps (Argo CD, etc.), direct changes to the cluster are undone by the next sync. Revert in Git instead",
            ),
        ]


class ComposeStrategy(RollbackStrategy):
    label = "Docker Compose"

    def detect(self, root: Path) -> bool:
        return any(root.glob("docker-compose*.yml")) or any(root.glob("compose*.y*ml"))

    def steps(self, version: str) -> list[Step]:
        return [
            Step(
                "Set the image tag to roll back to",
                f"export IMAGE_TAG={version}",
                "Assumes that the compose file reads the tag from a variable",
            ),
            Step("Pull the image", "docker compose pull"),
            Step("Recreate and start", "docker compose up -d --no-build"),
            Step("Check the status", "docker compose ps && docker compose logs --tail=100"),
        ]


class GitTagStrategy(RollbackStrategy):
    label = "Git tag + server"

    def detect(self, root: Path) -> bool:
        return (root / ".git").exists()

    def steps(self, version: str) -> list[Step]:
        return [
            Step("Check the tag to roll back to", f"git fetch --tags && git rev-parse {version}"),
            Step(
                "Deploy the version to roll back to",
                f"<deploy command> --ref {version}",
                "Preferably rerun the CI/CD deployment job with that tag (avoid manual builds)",
            ),
            Step(
                "Permanent fix",
                "git revert <offending commit>",
                "Revert on main so that the next deployment doesn't bring the problem back",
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
            Step("Check the current revision", "alembic current"),
            Step(
                "Downgrade by one revision",
                "alembic downgrade -1",
                "Check beforehand that downgrade() is implemented",
            ),
        ]


class RailsRollback(MigrationRollback):
    label = "Rails"

    def detect(self, root: Path) -> bool:
        return (root / "db" / "migrate").exists()

    def steps(self) -> list[Step]:
        return [
            Step("Check the migration status", "bin/rails db:migrate:status"),
            Step(
                "Roll back",
                "bin/rails db:rollback STEP=<n>",
                "Not possible for irreversible migrations",
            ),
        ]


class PrismaRollback(MigrationRollback):
    label = "Prisma"

    def detect(self, root: Path) -> bool:
        return (root / "prisma" / "migrations").exists()

    def steps(self) -> list[Step]:
        return [
            Step(
                "Consider a fix going forward (roll-forward)",
                None,
                "Prisma Migrate has no automatic down migrations. Prepare and apply the reverse SQL, then "
                "bring the history in line with `prisma migrate resolve --rolled-back <migration>`",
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
            f"# Rollback runbook (roll back to: {ctx.version})",
            "",
            f"- Deployment method: {ctx.strategy.label if ctx.strategy else 'unknown (needs checking)'}",
            f"- Migrations: {ctx.migration.label if ctx.migration else 'none / unknown'}",
            "",
            "## 0. Decision criteria",
            "- [ ] Error rate / latency is above the threshold (threshold: <fill in>)",
            "- [ ] Rolling back is faster and safer than rolling forward (deploying a fix)",
            "- [ ] Decided by: <fill in> / Carried out by: <fill in> / Contact: <fill in>",
        ]
        sections = []
        if ctx.migration:
            sections.append(
                ("Roll back the DB (decide from the diff whether before or after the app)", ctx.migration.steps())
            )
        if ctx.strategy:
            sections.append(("Roll back the application", ctx.strategy.steps(ctx.version)))
        sections.append(
            (
                "Verify",
                [
                    Step("Run smoke tests on the main user flows"),
                    Step("Confirm that the error rate is back to normal"),
                    Step("Tell the people involved that it is done, and open a postmortem"),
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
    parser.add_argument("--to", dest="target", default="<version to roll back to>")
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
