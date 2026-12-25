---
name: deploy-checklist
description: Presents the checks to make before a production deployment as a checklist that reflects the team's past incidents. Use for "pre-deployment check" or "/deploy-checklist".
metadata:
  version: "1.0.0"
---

# deploy-checklist

## Overview
Generates a pre-deployment checklist: common items, plus items added automatically from the repository layout (DB migrations, containers, environment variables, feature flags, etc.), plus **the team's past incidents (`incidents.md`)**. Items drawn from the team's own experience take priority over an exhaustive generic list.

## When to use
- Before a production release, or when preparing for a release decision meeting
- `/deploy-checklist [--base main]`

## Steps
1. Read `incidents.md` in the skill folder (suggest creating it if it doesn't exist). Format:
   ```markdown
   - [migration] ALTER on a large table caused lock waits → check the row count and lock mode beforehand
   - [env] Startup failed because a production environment variable was missing → check that new keys are registered in production
   ```
2. Run the script below as `scripts/deploy_checklist.py` to generate the checklist.
3. Claude reads the current diff (`git diff <base>`) and adds risks specific to the changes.
4. Present the list so that an owner and a result can be filled in for each item. **Claude itself never deploys.**
5. If a new incident happens after the deployment, suggest adding it to `incidents.md` (this is how the skill improves).

## Design (OOP)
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
- **Composite-style composition**: `ChecklistComposer` merges the output of several `ItemProvider`s in phase order and removes duplicates.
- `IncidentHistoryProvider` is a provider that reads a supporting file. It uses only past incidents whose tags match the repository's characteristics.

## Implementation (helper script: scripts/deploy_checklist.py)
```python
#!/usr/bin/env python3
"""deploy-checklist helper script: builds a pre-deployment checklist from the repository layout and past incidents."""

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
        return {1: "Before deployment", 2: "During deployment", 3: "After deployment"}[self.value]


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
    name = "Common"

    def provide(self, facts: RepoFacts) -> list[ChecklistItem]:
        return (
            self._items(
                Phase.BEFORE,
                "CI (tests, lint, build) has passed on the target commit",
                "The diff being released matches the tickets (no unintended changes included)",
                "The rollback procedure and decision criteria (who decides, based on what) are settled",
                "The deployment window is set and the people involved have been informed",
            )
            + self._items(Phase.DURING, "Watching the error rate and latency dashboards")
            + self._items(
                Phase.AFTER,
                "Ran smoke tests on the main user flows",
                "No new exceptions in the error logs (guideline: 15 to 30 minutes after deployment)",
            )
        )


class MigrationProvider(ItemProvider):
    name = "DB migrations"

    def provide(self, facts: RepoFacts) -> list[ChecklistItem]:
        if not facts.has_migrations:
            return []
        return self._items(
            Phase.BEFORE,
            "The migration is compatible with the old version of the app (expand → contract order)",
            "For changes to large tables, locking behavior and duration were checked on production-like data",
            "A down migration or a roll-forward plan is settled",
            "Confirmed that a backup / snapshot of the production DB was taken",
        )


class ContainerProvider(ItemProvider):
    name = "Containers"

    def provide(self, facts: RepoFacts) -> list[ChecklistItem]:
        if not facts.has_container:
            return []
        return self._items(
            Phase.BEFORE,
            "The tag / digest of the image to deploy matches the CI artifact",
            "Checked resource limits (CPU / memory) and health check settings",
        ) + self._items(Phase.DURING, "Old and new pods / containers can coexist during the rolling update")


class EnvProvider(ItemProvider):
    name = "Environment variables"

    def provide(self, facts: RepoFacts) -> list[ChecklistItem]:
        if not facts.has_env_example:
            return []
        return self._items(
            Phase.BEFORE,
            "New keys in `.env.example` are registered in the production settings (secrets, etc.) (check with env-check)",
        )


class IncidentHistoryProvider(ItemProvider):
    name = "Past incidents"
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
        return sorted(out, key=lambda i: i.phase)  # The stable sort keeps the provider order


class MarkdownChecklistRenderer:
    def render(self, items: list[ChecklistItem]) -> str:
        lines = ["# Pre-deployment checklist"]
        for phase in Phase:
            group = [i for i in items if i.phase is phase]
            if group:
                lines += ["", f"## {phase.label}"] + [
                    f"- [ ] {i.text} _({i.source})_" for i in group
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

## Output format
```markdown
# Pre-deployment checklist (<release name>)
## Before deployment
- [ ] Item _(source)_
## During deployment
## After deployment
## Risks specific to this change (added by Claude)
```

## Constraints and notes
- Generic items alone have little value. Maintaining `incidents.md` is strongly recommended.
- Globs containing `**/` can take a while in large repositories.
- A person decides whether the checklist is complete.

## Versioning (SemVer)
- MAJOR: incompatible changes to the `incidents.md` format or the output format
- MINOR: new providers
- PATCH: fixes to item wording or detection patterns

| Version | Date | Changes |
|---|---|---|
| 1.0.0 | 2026-10-13 | Initial release (implemented by inference from the summary of an article) |
