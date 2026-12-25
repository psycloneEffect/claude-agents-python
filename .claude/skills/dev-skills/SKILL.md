---
name: dev-skills
description: The parent (hub) of the 20 development skills. Picks the right skill for a request and runs skills in order for workflows such as review and release. Use for "which skill should I use?", "run all the checks before I open a PR", "prepare a release" or "/dev-skills".
metadata:
  version: "1.0.0"
---

# dev-skills

## Overview
The parent of the 20 skills under `.claude/skills/` (code review, testing, documentation, refactoring, deployment and operations, communication and management). It has three roles and leaves the actual work to the child skills.

1. **Routing**: pick the child skill that fits the request
2. **Workflows**: run several skills together in a fixed order
3. **Governance**: one place for the common rules (`code-review/checklist.md`) and versioning (SemVer)

## When to use
- Requests where it isn't clear which skill to use
- Requests that span several skills, such as "run everything before the PR" or "prepare a release"
- Listing the skills and their versions (`/dev-skills list`)

## Skill catalog
| Category | Skill | Purpose | Main input |
|---|---|---|---|
| Code review | `code-review` | Consistent review of readability, security and performance | Path / diff |
| | `security-check` | Find risks from the OWASP Top 10 perspective | Path |
| | `perf-review` | Point out N+1 queries, nested loops and inefficient queries | Path |
| | `naming-review` | Check that naming conventions are consistent | Path |
| Testing | `test-gen` | Generate unit test skeletons | File |
| | `e2e-scenario` | Gherkin scenarios from a user story | Story |
| | `edge-case-finder` | List boundary values and error cases | File, function |
| Documentation | `doc-gen` | Generate docstrings / JSDoc / TSDoc | Path |
| | `readme-update` | Update the README to match the diff | Base branch |
| | `changelog-writer` | CHANGELOG and a suggested next version | Tag range |
| | `api-doc` | Generate a draft OpenAPI spec | Path |
| Refactoring | `refactor` | Remove duplication, split functions, reorganize responsibilities | Path |
| | `type-strengthen` | Stricter TypeScript types | Path / tsconfig |
| | `sql-optimize` | Improve slow queries, design indexes | .sql / log |
| Deployment and operations | `deploy-checklist` | Checklist before a production deployment | Repository |
| | `rollback-guide` | Rollback runbook | Version to roll back to |
| | `env-check` | Detect missing and differing environment variables | .env files |
| Communication and management | `commit-msg` | Conventional Commits messages | Staged diff |
| | `pr-description` | Description that follows the PR template | Base branch |
| | `task-breakdown` | Break down tasks and turn them into issues | Requirements |

Check each skill's version in the output of `scripts/skill_registry.py` (versions are left out of this table so they aren't maintained in two places).

## Routing rules
1. If the user names a skill (`/xxx`), use it. This skill stays out of the way.
2. If the request has a single purpose, pick the one child skill whose "Purpose" in the catalog is closest and follow the steps in its SKILL.md.
3. If the request has several purposes, or matches the name or intent of a workflow below, run the workflow.
4. If no child skill fits, don't force one; handle the request as usual. If it would make a good new skill, mention that briefly at the end.

Announce the chosen skill in one line before running it (e.g. "Checking this with `security-check`").

## Workflows
Run each step by following the child skill's SKILL.md. **If a step produces a High finding or a validation error, don't move on: report it and ask the user how to proceed.**

### A. Pre-PR check ("run all the checks before I open a PR")
1. `code-review` (applies `checklist.md`)
2. `security-check` (conditional: the changes touch external input, authentication or SQL)
3. `perf-review` (conditional: the changes touch loops or database access)
4. `test-gen` / `edge-case-finder` (conditional: no tests were added)
5. `readme-update` / `doc-gen` (conditional: public interfaces, settings or dependencies changed)
6. `commit-msg` → `pr-description`

### B. Release preparation ("prepare a release")
1. `changelog-writer` (settle the suggested next version; the user makes the final decision)
2. `env-check`
3. `deploy-checklist` (reflects the `env-check` results)
4. `rollback-guide` (version to roll back to = the current production version)

### C. Starting a new feature ("I want to build this feature")
1. `task-breakdown`
2. `e2e-scenario` (turns acceptance criteria into scenarios)
3. `api-doc` (conditional: an API is added or changed)

### D. Quality improvement ("I want to reduce technical debt")
1. `refactor` (first check whether characterization tests exist)
2. `type-strengthen` ※TypeScript
3. `sql-optimize` (conditional: there are slow queries)
4. `naming-review`

If you skip a conditional step, give the reason in one line in the final report.

## Common rules (apply to every child skill)
- `code-review/checklist.md` is the source of truth for team conventions. If a child skill contradicts it, checklist.md wins.
- Helper script results are heuristic. Don't take them as conclusions; Claude reads the code to confirm them.
- Don't write to anything external (commits, creating PRs or issues, deployments, production database operations). Present the command or text and let the user run it.
- Never put secrets (`.env` values, tokens) in the conversation or in reports.

## Final report for a workflow
```markdown
## <workflow name> results
| Step | Skill | Result | Action needed |
|---|---|---|---|
| 1 | code-review | High 0 / Medium 2 | 2 |
### Findings that need action (by severity)
### Skipped steps and why
### Next actions
```

## Design (OOP): skill registry
A helper script that checks the skills for consistency (names, versions, sync with scripts) and generates the catalog.
```mermaid
classDiagram
    class SemVer {+major +minor +patch +parse(s)$}
    class SkillManifest {+name +description +version +directory +script_versions +load(dir)$}
    class SkillRegistry {+manifests +discover(root)$ +get(name)}
    class ManifestRule {<<abstract>> +check(SkillManifest) list~str~}
    ManifestRule <|-- NameRule
    ManifestRule <|-- DescriptionRule
    ManifestRule <|-- SemVerRule
    ManifestRule <|-- ScriptVersionSyncRule
    RegistryAuditor o-- ManifestRule
    RegistryAuditor --> SkillRegistry
    SkillRegistry o-- SkillManifest
    SkillManifest --> SemVer
```
- `SkillManifest` is a value object that reads the frontmatter of SKILL.md and `__version__` in `scripts/*.py`.
- Check rules can be added as **Strategies** (e.g. a rule for whether checklist.md is referenced).

## Implementation (helper script: scripts/skill_registry.py)
```python
#!/usr/bin/env python3
"""dev-skills helper script: lists the skills and checks their consistency (names, SemVer, script versions)."""

from __future__ import annotations

import argparse
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path

__version__ = "1.0.0"
HUB_NAME = "dev-skills"


@dataclass(frozen=True, order=True)
class SemVer:
    major: int
    minor: int
    patch: int

    _RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")

    @classmethod
    def parse(cls, text: str) -> SemVer:
        m = cls._RE.match(text.strip())
        if not m:
            raise ValueError(f"Not SemVer (MAJOR.MINOR.PATCH): {text!r}")
        return cls(*map(int, m.groups()))

    def __str__(self) -> str:
        return f"{self.major}.{self.minor}.{self.patch}"


@dataclass(frozen=True)
class SkillManifest:
    directory: Path
    name: str
    description: str
    version: str
    script_versions: dict[str, str] = field(default_factory=dict)

    _FRONTMATTER = re.compile(r"\A---\n(.*?)\n---\n", re.DOTALL)

    @classmethod
    def load(cls, directory: Path) -> SkillManifest:
        text = (directory / "SKILL.md").read_text(encoding="utf-8")
        m = cls._FRONTMATTER.match(text)
        fm = m.group(1) if m else ""

        def field_of(key: str) -> str:
            hit = re.search(rf"^\s*{key}:\s*(.+)$", fm, re.MULTILINE)
            return hit.group(1).strip().strip("'\"") if hit else ""

        scripts = {}
        for py in sorted((directory / "scripts").glob("*.py")):
            hit = re.search(
                r"^__version__\s*=\s*[\"']([^\"']+)", py.read_text(encoding="utf-8"), re.MULTILINE
            )
            scripts[py.name] = hit.group(1) if hit else ""
        return cls(
            directory, field_of("name"), field_of("description"), field_of("version"), scripts
        )


class SkillRegistry:
    def __init__(self, manifests: list[SkillManifest]) -> None:
        self.manifests = sorted(manifests, key=lambda m: m.name)

    @classmethod
    def discover(cls, root: Path) -> SkillRegistry:
        return cls(
            [SkillManifest.load(d) for d in sorted(root.iterdir()) if (d / "SKILL.md").is_file()]
        )

    def get(self, name: str) -> SkillManifest | None:
        return next((m for m in self.manifests if m.name == name), None)

    def children(self) -> list[SkillManifest]:
        return [m for m in self.manifests if m.name != HUB_NAME]


class ManifestRule(ABC):
    @abstractmethod
    def check(self, m: SkillManifest) -> list[str]: ...


class NameRule(ManifestRule):
    """The name matches the directory name and uses only lowercase letters, digits and hyphens (64 characters or fewer)."""

    _RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")

    def check(self, m: SkillManifest) -> list[str]:
        errors = []
        if m.name != m.directory.name:
            errors.append(f"name `{m.name}` does not match the directory name `{m.directory.name}`")
        if not self._RE.match(m.name) or len(m.name) > 64:
            errors.append(f"name `{m.name}` must use lowercase letters, digits and hyphens, and be 64 characters or fewer")
        return errors


class DescriptionRule(ManifestRule):
    def __init__(self, max_len: int = 1024) -> None:
        self.max_len = max_len

    def check(self, m: SkillManifest) -> list[str]:
        if not m.description:
            return ["description is missing (the skill will not be selected automatically)"]
        return (
            [f"description is {len(m.description)} characters long (limit {self.max_len})"]
            if len(m.description) > self.max_len
            else []
        )


class SemVerRule(ManifestRule):
    def check(self, m: SkillManifest) -> list[str]:
        try:
            SemVer.parse(m.version)
            return []
        except ValueError as exc:
            return [f"metadata.version: {exc}"]


class ScriptVersionSyncRule(ManifestRule):
    """A helper script's __version__ must match the version in SKILL.md (so that neither is raised alone)."""

    def check(self, m: SkillManifest) -> list[str]:
        return [
            f"__version__ {v or '(none)'} in scripts/{name} does not match {m.version} in SKILL.md"
            for name, v in m.script_versions.items()
            if v != m.version
        ]


class RegistryAuditor:
    def __init__(self, rules: list[ManifestRule]) -> None:
        self.rules = rules

    def audit(self, registry: SkillRegistry) -> dict[str, list[str]]:
        result = {
            m.name or m.directory.name: [e for r in self.rules for e in r.check(m)]
            for m in registry.manifests
        }
        return {k: v for k, v in result.items() if v}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["list", "audit"], nargs="?", default="list")
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parents[2],
        help="skills directory (default: two levels above this script)",
    )
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    registry = SkillRegistry.discover(args.root)
    if args.command == "list":
        print("| Skill | Version | Scripts |\n|---|---|---|")
        for m in registry.manifests:
            print(f"| `{m.name}` | {m.version} | {', '.join(m.script_versions) or '-'} |")
        print(
            f"\nTotal: {len(registry.manifests)} skills ({len(registry.children())} child skills)",
            file=sys.stderr,
        )
        return 0
    problems = RegistryAuditor(
        [NameRule(), DescriptionRule(), SemVerRule(), ScriptVersionSyncRule()]
    ).audit(registry)
    if not problems:
        print(f"OK: all {len(registry.manifests)} skills are consistent.")
        return 0
    for name, errors in problems.items():
        print(f"## {name}\n" + "\n".join(f"- {e}" for e in errors))
    return 1


if __name__ == "__main__":
    sys.exit(main())
```

## Versioning (SemVer)
**Each skill is versioned independently.** Always keep a skill's `metadata.version` and `__version__` in its helper script the same (checked by `audit`).

| Change | Part to raise |
|---|---|
| Incompatible changes to the output format, CLI arguments, exit codes or input format | MAJOR |
| Backward-compatible additions of rules, supported languages or features | MINOR |
| False-positive fixes, wording fixes, clearer documentation | PATCH |

For this skill (dev-skills) itself:
- MAJOR: incompatible changes to workflow steps or stop conditions, removing or renaming child skills
- MINOR: new child skills or workflows
- PATCH: fixes to wording or catalog descriptions

When you change a skill, add a row to its version history table and make sure `python3 .claude/skills/dev-skills/scripts/skill_registry.py audit` passes.

| Version | Date | Changes |
|---|---|---|
| 1.0.0 | 2026-10-13 | Initial release (hub for 20 skills, 4 workflows, registry audit) |
