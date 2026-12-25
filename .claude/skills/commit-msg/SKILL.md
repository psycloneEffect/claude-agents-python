---
name: commit-msg
description: Generates a commit message that follows Conventional Commits from the staged changes. Use for "write a commit message" or "/commit-msg".
metadata:
  version: "1.0.0"
---

# commit-msg

## Overview
Infers the commit type (feat / fix / docs / test / ci / build / refactor / chore) and scope from the files in `git diff --cached` and builds a message template that follows the convention. Claude reads the diff itself and writes the "what and why" of the subject. The message is checked against the convention before it is presented.

## When to use
- Right before committing
- `/commit-msg`

## Steps
1. If nothing is staged, say so and stop (don't run `git add` on your own).
2. Run the script below as `scripts/commit_msg.py` to get the inferred type, scope and template.
3. Claude reads `git diff --cached` and writes the following.
   - Subject: what was done, in the imperative present tense (72 characters or fewer, no trailing period)
   - Body: why the change was made and why alternatives were rejected (only when needed)
   - For breaking changes, `!` and a `BREAKING CHANGE:` footer
4. If the changes serve several purposes, suggest splitting the commit.
5. Check the message with `--validate "<message>"` and present it. **The user runs the commit.**

## Design (OOP)
```mermaid
classDiagram
    class StagedChange {+status +path}
    class StagedChangeReader {+read(repo) list~StagedChange~}
    class TypeRule {<<abstract>> +infer(changes) str|None}
    TypeRule <|-- DocsOnlyRule
    TypeRule <|-- TestsOnlyRule
    TypeRule <|-- CiOnlyRule
    TypeRule <|-- BuildOnlyRule
    TypeRule <|-- NewFeatureRule
    class TypeInferer {+infer(changes) str}
    TypeInferer o-- TypeRule
    class CommitMessage {+type +scope +subject +breaking +validate() list~str~ +render() str}
    CommitMsgService --> StagedChangeReader
    CommitMsgService --> TypeInferer
    CommitMsgService --> CommitMessage
```
- **Chain of Responsibility**: type inference rules are evaluated in priority order and the first conclusion wins. If none applies, it is left to Claude.
- `CommitMessage` is a **value object** that validates itself against the convention (`validate`).

## Implementation (helper script: scripts/commit_msg.py)
```python
#!/usr/bin/env python3
"""commit-msg helper script: drafts a Conventional Commits message from staged changes and validates messages."""

from __future__ import annotations

import argparse
import fnmatch
import re
import subprocess
import sys
from abc import ABC, abstractmethod
from collections import Counter
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

__version__ = "1.0.0"
FENCE = "`" * 3  # Markdown code fence (built as a string so that it doesn't break this file's own fences)
ALLOWED_TYPES = (
    "feat",
    "fix",
    "docs",
    "style",
    "refactor",
    "perf",
    "test",
    "build",
    "ci",
    "chore",
    "revert",
)


@dataclass(frozen=True)
class StagedChange:
    status: str  # A / M / D / R
    path: str

    def matches(self, *patterns: str) -> bool:
        name = PurePosixPath(self.path).name
        return any(fnmatch.fnmatch(self.path, p) or fnmatch.fnmatch(name, p) for p in patterns)


class StagedChangeReader:
    def read(self, repo: Path) -> list[StagedChange]:
        out = subprocess.run(
            ["git", "diff", "--cached", "--name-status"],
            cwd=repo,
            capture_output=True,
            text=True,
            check=True,
        ).stdout
        changes = []
        for line in out.splitlines():
            parts = line.split("\t")
            if len(parts) >= 2:
                changes.append(StagedChange(parts[0][0], parts[-1]))
        return changes


class TypeRule(ABC):
    @abstractmethod
    def infer(self, changes: list[StagedChange]) -> str | None: ...


class _AllMatchRule(TypeRule):
    commit_type: str
    patterns: tuple[str, ...]

    def infer(self, changes: list[StagedChange]) -> str | None:
        return (
            self.commit_type
            if changes and all(c.matches(*self.patterns) for c in changes)
            else None
        )


class DocsOnlyRule(_AllMatchRule):
    commit_type, patterns = "docs", ("*.md", "*.rst", "*.adoc", "docs/*", "LICENSE*")


class TestsOnlyRule(_AllMatchRule):
    commit_type, patterns = (
        "test",
        ("tests/*", "test/*", "*_test.*", "*.test.*", "*.spec.*", "test_*.py", "*/__tests__/*"),
    )


class CiOnlyRule(_AllMatchRule):
    commit_type, patterns = (
        "ci",
        (".github/workflows/*", ".gitlab-ci.yml", ".circleci/*", "Jenkinsfile"),
    )


class BuildOnlyRule(_AllMatchRule):
    commit_type, patterns = (
        "build",
        (
            "package.json",
            "*lock*",
            "pyproject.toml",
            "requirements*.txt",
            "Dockerfile",
            "go.mod",
            "go.sum",
            "Makefile",
        ),
    )


class NewFeatureRule(TypeRule):
    """If new source files are added, feat is likely (but not certain)."""

    def infer(self, changes: list[StagedChange]) -> str | None:
        src = [
            c
            for c in changes
            if c.status == "A" and not c.matches("*.md", "tests/*", "*.test.*", "test_*.py")
        ]
        return "feat" if src else None


class TypeInferer:
    def __init__(self, rules: list[TypeRule]) -> None:
        self.rules = rules

    def infer(self, changes: list[StagedChange]) -> str:
        for rule in self.rules:
            result = rule.infer(changes)
            if result:
                return result
        return "<feat|fix|refactor|perf: decide from the diff>"


class ScopeInferer:
    GENERIC_DIRS = {"src", "lib", "app", "pkg", "internal", "packages"}

    def infer(self, changes: list[StagedChange]) -> str | None:
        heads = []
        for c in changes:
            parts = [p for p in PurePosixPath(c.path).parts[:-1] if p not in self.GENERIC_DIRS]
            heads.append(parts[0] if parts else None)
        counter = Counter(h for h in heads if h)
        if not counter:
            return None
        scope, count = counter.most_common(1)[0]
        return scope if count == len(changes) else None  # No scope if the changes span several areas


@dataclass(frozen=True)
class CommitMessage:
    type: str
    scope: str | None
    subject: str
    breaking: bool = False
    body: str = ""

    _HEADER = re.compile(
        r"^(?P<type>\w+)(?:\((?P<scope>[\w./-]+)\))?(?P<bang>!)?: (?P<subject>.+)$"
    )

    @classmethod
    def parse(cls, text: str) -> CommitMessage:
        header, _, body = text.strip().partition("\n")
        m = cls._HEADER.match(header)
        if not m:
            raise ValueError("The header is not in the form `type(scope): subject`")
        breaking = bool(m["bang"]) or "BREAKING CHANGE:" in body
        return cls(m["type"], m["scope"], m["subject"], breaking, body.strip())

    def validate(self) -> list[str]:
        errors = []
        if self.type not in ALLOWED_TYPES:
            errors.append(f"type `{self.type}` is not in the allowed list: {', '.join(ALLOWED_TYPES)}")
        if len(self.header) > 72:
            errors.append(f"The header is {len(self.header)} characters long (72 or fewer recommended)")
        if self.subject.endswith((".", "。")):
            errors.append("The subject should not end with a period")
        if self.subject[:1].isupper() and self.subject[:1].isascii():
            errors.append("English subjects conventionally start in lowercase (project conventions take precedence)")
        return errors

    @property
    def header(self) -> str:
        scope = f"({self.scope})" if self.scope else ""
        return f"{self.type}{scope}{'!' if self.breaking else ''}: {self.subject}"

    def render(self) -> str:
        return self.header + (f"\n\n{self.body}" if self.body else "")


class CommitMsgService:
    def __init__(
        self, reader: StagedChangeReader, type_inferer: TypeInferer, scope_inferer: ScopeInferer
    ) -> None:
        self.reader, self.type_inferer, self.scope_inferer = reader, type_inferer, scope_inferer

    def draft(self, repo: Path) -> tuple[list[StagedChange], CommitMessage]:
        changes = self.reader.read(repo)
        msg = CommitMessage(
            self.type_inferer.infer(changes),
            self.scope_inferer.infer(changes),
            "<what was done, in the imperative>",
            body="<why it was changed (if needed)>",
        )
        return changes, msg


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument("--validate", metavar="MESSAGE", help="only check a message against the convention")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    if args.validate is not None:
        try:
            errors = CommitMessage.parse(args.validate).validate()
        except ValueError as exc:
            errors = [str(exc)]
        print("OK" if not errors else "\n".join(f"- {e}" for e in errors))
        return 0 if not errors else 1
    service = CommitMsgService(
        StagedChangeReader(),
        TypeInferer(
            [DocsOnlyRule(), TestsOnlyRule(), CiOnlyRule(), BuildOnlyRule(), NewFeatureRule()]
        ),
        ScopeInferer(),
    )
    try:
        changes, msg = service.draft(args.repo)
    except subprocess.CalledProcessError as exc:
        print(f"Failed to run git: {exc.stderr.strip()}", file=sys.stderr)
        return 2
    if not changes:
        print("There are no staged changes.", file=sys.stderr)
        return 1
    print("## Staged changes")
    print("\n".join(f"- {c.status} {c.path}" for c in changes))
    print(f"\n## Template\n{FENCE}\n{msg.render()}\n{FENCE}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## Output format
```text
feat(auth): add SSO login via OIDC

Add OIDC alongside the existing password authentication to integrate with the company IdP.
```
- Write in the language of the repository's existing commits (`git log -20 --oneline`).

## Constraints and notes
- The type is inferred from file paths only. Telling `fix` from `refactor` requires reading the diff.
- Don't run `git commit` (it needs the user's confirmation).
- If the repository has commitlint or similar settings, those conventions take precedence.

## Versioning (SemVer)
- MAJOR: incompatible changes to the allowed types or header convention
- MINOR: new inference rules
- PATCH: fixes to inference or validation

| Version | Date | Changes |
|---|---|---|
| 1.0.0 | 2026-10-13 | Initial release (implemented by inference from the summary of an article) |
