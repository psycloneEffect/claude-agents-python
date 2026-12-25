---
name: readme-update
description: Finds the parts of the README that need updating for the current changes (git diff) and updates them. Use for "update the README" or "/readme-update".
metadata:
  version: "1.0.0"
---

# readme-update

## Overview
Analyzes the files changed since the base branch and works out which README sections (installation, configuration, usage, scripts, and so on) they affect. The script judges the impact; Claude reads the diff and updates the text.

## When to use
- Before opening a PR, or after changing dependencies, environment variables or CLI options
- `/readme-update [--base main]`

## Steps
1. Run the script below as `scripts/readme_update.py` to get an update plan (the list of affected sections).
2. For each impact, Claude reads `git diff <base> -- <file>` and updates the matching README section.
   - If the section doesn't exist, propose adding it (don't restructure the README on your own)
3. Make command examples, version numbers and environment variable names match the diff exactly.
4. Show the README diff to the user.

## Design (OOP)
```mermaid
classDiagram
    class GitClient {+changed_files(base) list~str~}
    class ReadmeDocument {+sections +find(keywords) Section}
    class ImpactRule {<<abstract>> +matches(path) bool +keywords +reason}
    ImpactRule <|-- DependencyImpact
    ImpactRule <|-- EnvImpact
    ImpactRule <|-- CliImpact
    ImpactRule <|-- ScriptImpact
    ImpactRule <|-- DockerImpact
    ReadmeUpdatePlanner --> GitClient
    ReadmeUpdatePlanner --> ReadmeDocument
    ReadmeUpdatePlanner o-- ImpactRule
```
- `GitClient` is an **adapter** that hides running external commands. Tests can swap in a fake (dependency injection).
- `ImpactRule` maps file paths to keywords in README headings.

## Implementation (helper script: scripts/readme_update.py)
```python
#!/usr/bin/env python3
"""readme-update helper script: works out which README sections need updating from the changed files."""

from __future__ import annotations

import argparse
import fnmatch
import re
import subprocess
import sys
from abc import ABC
from dataclasses import dataclass
from pathlib import Path

__version__ = "1.0.0"


class GitClient:
    def __init__(self, repo: Path) -> None:
        self.repo = repo

    def changed_files(self, base: str) -> list[str]:
        result = subprocess.run(
            ["git", "diff", "--name-only", f"{base}...HEAD"],
            cwd=self.repo,
            capture_output=True,
            text=True,
            check=True,
        )
        return [l for l in result.stdout.splitlines() if l]


@dataclass(frozen=True)
class Section:
    title: str
    line: int


class ReadmeDocument:
    def __init__(self, path: Path) -> None:
        self.path = path
        text = path.read_text(encoding="utf-8") if path.exists() else ""
        self.sections = [
            Section(m.group(2).strip(), text[: m.start()].count("\n") + 1)
            for m in re.finditer(r"^(#{1,6})\s+(.+)$", text, re.MULTILINE)
        ]

    def find(self, keywords: tuple[str, ...]) -> Section | None:
        return next(
            (s for s in self.sections if any(k.lower() in s.title.lower() for k in keywords)), None
        )


class ImpactRule(ABC):
    patterns: tuple[str, ...]
    keywords: tuple[str, ...]
    reason: str

    def matches(self, path: str) -> bool:
        name = Path(path).name
        return any(fnmatch.fnmatch(path, p) or fnmatch.fnmatch(name, p) for p in self.patterns)


class DependencyImpact(ImpactRule):
    patterns = (
        "package.json",
        "pyproject.toml",
        "requirements*.txt",
        "go.mod",
        "Gemfile",
        "Cargo.toml",
        ".nvmrc",
        ".python-version",
        ".tool-versions",
    )
    keywords = ("install", "インストール", "requirement", "必要", "setup", "セットアップ", "前提")
    reason = "Dependencies or runtime version changed"


class EnvImpact(ImpactRule):
    patterns = (".env.example", ".env.sample", "*.env.example", "config/*.yml", "settings.py")
    keywords = ("config", "設定", "environment", "環境変数")
    reason = "Settings or environment variables changed"


class CliImpact(ImpactRule):
    patterns = ("*cli*", "*/commands/*", "bin/*", "*__main__.py")
    keywords = ("usage", "使い方", "cli", "command", "コマンド")
    reason = "CLI or commands changed"


class ScriptImpact(ImpactRule):
    patterns = ("Makefile", "justfile", "Taskfile.yml", "scripts/*")
    keywords = ("development", "開発", "script", "test", "テスト", "build", "ビルド")
    reason = "Development scripts changed"


class DockerImpact(ImpactRule):
    patterns = ("Dockerfile", "docker-compose*.yml", "compose*.yaml", "compose*.yml")
    keywords = ("docker", "コンテナ", "deploy", "デプロイ", "起動")
    reason = "Container setup changed"


@dataclass(frozen=True)
class PlanItem:
    rule: str
    reason: str
    files: tuple[str, ...]
    section: Section | None


class ReadmeUpdatePlanner:
    def __init__(self, git: GitClient, readme: ReadmeDocument, rules: list[ImpactRule]) -> None:
        self.git, self.readme, self.rules = git, readme, rules

    def plan(self, base: str) -> list[PlanItem]:
        changed = self.git.changed_files(base)
        items = []
        for rule in self.rules:
            files = tuple(f for f in changed if rule.matches(f))
            if files:
                items.append(
                    PlanItem(
                        type(rule).__name__, rule.reason, files, self.readme.find(rule.keywords)
                    )
                )
        return items


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default="main")
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument("--readme", default="README.md")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    planner = ReadmeUpdatePlanner(
        GitClient(args.repo),
        ReadmeDocument(args.repo / args.readme),
        [DependencyImpact(), EnvImpact(), CliImpact(), ScriptImpact(), DockerImpact()],
    )
    try:
        items = planner.plan(args.base)
    except subprocess.CalledProcessError as exc:
        print(f"Failed to run git: {exc.stderr.strip()}", file=sys.stderr)
        return 2
    if not items:
        print(
            "No changes likely to affect the README were found (Claude judges new features in the code separately)."
        )
        return 0
    print("| Impact | Changed files | README section |\n|---|---|---|")
    for it in items:
        sec = (
            f"{it.section.title} (L{it.section.line})"
            if it.section
            else "**None → consider adding one**"
        )
        print(f"| {it.reason} | {', '.join(it.files)} | {sec} |")
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## Output format
- The update plan table (the script output above)
- A unified diff of the README
- Impacts you didn't act on, and why

## Constraints and notes
- Detection is based on file-name patterns, so new features themselves (a new API, say) aren't detected. Claude judges them from the commits.
- Don't invent descriptions of features the README doesn't cover.

## Versioning (SemVer)
- MAJOR: incompatible changes to CLI arguments or output
- MINOR: new ImpactRules
- PATCH: fixes to patterns and keywords

| Version | Date | Changes |
|---|---|---|
| 1.0.0 | 2026-10-13 | Initial release (implemented by inference from the summary of an article) |
