---
name: env-check
description: Detects missing environment variables, differences between production and development, and keys used in code but never defined. Use for "check the environment variables" or "/env-check".
metadata:
  version: "1.0.0"
---

# env-check

## Overview
Compares `.env.example` (the source of truth), each environment's `.env*` file and the references in source code (`os.environ` / `os.getenv` / `process.env` / `import.meta.env`, etc.) to detect missing settings, undeclared use and possible development values in production. **Never prints the values themselves.**

## When to use
- Before deployment (referenced from `deploy-checklist`), PRs that add or remove environment variables
- `/env-check [--env .env.production]`

## Steps
1. Run the script below as `scripts/env_check.py`.
2. Claude classifies the results.
   - Undeclared use: suggest adding the key to `.env.example` (with a comment explaining it)
   - Defined but unused: a candidate for removal (but check whether an external tool reads it)
   - Unsafe production value: report only the key name, never the value
3. If keys are managed in a secret manager or CI variables, ask the user for the list of keys (without values) and compare against it.

## Design (OOP)
```mermaid
classDiagram
    class EnvFile {+path +entries +keys() +parse(path)$}
    class CodeEnvScanner {+scan(root) dict}
    class EnvContext {+example +targets +usages}
    class EnvCheck {<<abstract>> +run(EnvContext) list~EnvIssue~}
    EnvCheck <|-- MissingInTargetCheck
    EnvCheck <|-- UndeclaredUsageCheck
    EnvCheck <|-- UnusedDeclarationCheck
    EnvCheck <|-- ProductionSafetyCheck
    EnvChecker o-- EnvCheck
    EnvChecker --> EnvContext
```
- Collecting input (`EnvContext`) and judging it (`EnvCheck`) are separate. Each check can be tested on its own.
- `EnvIssue` holds no values by design, so secrets can't leak through reports.

## Implementation (helper script: scripts/env_check.py)
```python
#!/usr/bin/env python3
"""env-check helper script: checks where environment variables are defined and used, and how environments differ (never prints values)."""

from __future__ import annotations

import argparse
import re
import sys
from abc import ABC, abstractmethod
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path

__version__ = "1.0.0"
SOURCE_SUFFIXES = {".py", ".js", ".ts", ".tsx", ".jsx", ".mjs", ".cjs", ".rb", ".go", ".php"}
EXCLUDE_DIRS = {".git", "node_modules", ".venv", "venv", "dist", "build"}


@dataclass(frozen=True)
class EnvFile:
    path: Path
    entries: dict[str, str]

    _LINE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$")

    @classmethod
    def parse(cls, path: Path) -> EnvFile:
        entries = {}
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.lstrip().startswith("#"):
                continue
            m = cls._LINE.match(line)
            if m:
                entries[m.group(1)] = m.group(2).split(" #")[0].strip().strip("'\"")
        return cls(path, entries)

    def keys(self) -> set[str]:
        return set(self.entries)


class CodeEnvScanner:
    _PATTERNS = [
        re.compile(r"os\.environ(?:\.get)?\s*[\[(]\s*[\"']([A-Z0-9_]+)"),
        re.compile(r"os\.getenv\(\s*[\"']([A-Z0-9_]+)"),
        re.compile(r"process\.env\.([A-Z0-9_]+)"),
        re.compile(r"process\.env\[\s*[\"']([A-Z0-9_]+)"),
        re.compile(r"import\.meta\.env\.([A-Z0-9_]+)"),
        re.compile(r"ENV\.fetch\(\s*[\"']([A-Z0-9_]+)|ENV\[\s*[\"']([A-Z0-9_]+)"),
        re.compile(r"os\.Getenv\(\s*\"([A-Z0-9_]+)"),
        re.compile(r"(?<![.\w])getenv\(\s*[\"']([A-Z0-9_]+)"),
    ]

    def scan(self, root: Path) -> dict[str, list[str]]:
        usages: dict[str, list[str]] = defaultdict(list)
        for path in root.rglob("*"):
            if (
                path.suffix not in SOURCE_SUFFIXES
                or EXCLUDE_DIRS & set(path.parts)
                or not path.is_file()
            ):
                continue
            try:
                lines = path.read_text(encoding="utf-8").splitlines()
            except UnicodeDecodeError:
                continue
            for no, line in enumerate(lines, 1):
                for regex in self._PATTERNS:
                    for m in regex.finditer(line):
                        key = next(g for g in m.groups() if g)
                        usages[key].append(f"{path}:{no}")
        return dict(usages)


@dataclass
class EnvContext:
    example: EnvFile
    targets: list[EnvFile]
    usages: dict[str, list[str]] = field(default_factory=dict)


@dataclass(frozen=True)
class EnvIssue:
    check: str
    key: str
    where: str  # Deliberately holds no value


class EnvCheck(ABC):
    name: str

    @abstractmethod
    def run(self, ctx: EnvContext) -> list[EnvIssue]: ...


class MissingInTargetCheck(EnvCheck):
    name = "Missing (in the example but not in the environment)"

    def run(self, ctx: EnvContext) -> list[EnvIssue]:
        return [
            EnvIssue(self.name, k, t.path.name)
            for t in ctx.targets
            for k in sorted(ctx.example.keys() - t.keys())
        ]


class UndeclaredUsageCheck(EnvCheck):
    name = "Undeclared (used in code but not in the example)"
    IGNORED = {"NODE_ENV", "PATH", "HOME", "PORT", "CI", "TZ", "LANG", "PWD", "USER"}

    def run(self, ctx: EnvContext) -> list[EnvIssue]:
        return [
            EnvIssue(self.name, k, ", ".join(locs[:3]))
            for k, locs in sorted(ctx.usages.items())
            if k not in ctx.example.keys() | self.IGNORED
        ]


class UnusedDeclarationCheck(EnvCheck):
    name = "Possibly unused (in the example but never referenced)"

    def run(self, ctx: EnvContext) -> list[EnvIssue]:
        return [
            EnvIssue(self.name, k, ctx.example.path.name)
            for k in sorted(ctx.example.keys() - set(ctx.usages))
        ]


class ProductionSafetyCheck(EnvCheck):
    """Detects empty values, local-only values, placeholders and enabled debugging in production files."""

    name = "Possibly dangerous production value"
    _UNSAFE_VALUE = re.compile(
        r"localhost|127\.0\.0\.1|changeme|example|dummy|^xxx+$|^todo$", re.IGNORECASE
    )
    _DEBUG_KEY = re.compile(r"DEBUG|VERBOSE", re.IGNORECASE)
    _TRUTHY = re.compile(r"^(true|1|yes|on)$", re.IGNORECASE)

    def _unsafe(self, key: str, value: str) -> bool:
        if value == "" or self._UNSAFE_VALUE.search(value):
            return True
        return bool(self._DEBUG_KEY.search(key) and self._TRUTHY.match(value))

    def run(self, ctx: EnvContext) -> list[EnvIssue]:
        return [
            EnvIssue(self.name, k, t.path.name)
            for t in ctx.targets
            if "prod" in t.path.name.lower()
            for k, v in t.entries.items()
            if self._unsafe(k, v)
        ]


class EnvChecker:
    def __init__(self, checks: list[EnvCheck]) -> None:
        self.checks = checks

    def run(self, ctx: EnvContext) -> list[EnvIssue]:
        return [i for c in self.checks for i in c.run(ctx)]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument("--example", default=".env.example")
    parser.add_argument(
        "--env", action="append", default=[], help="file to compare (repeatable). Detects .env* when omitted"
    )
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    example_path = args.repo / args.example
    if not example_path.exists():
        print(
            f"{example_path} does not exist. Suggest creating the definition file first.",
            file=sys.stderr,
        )
        return 2
    target_paths = [args.repo / e for e in args.env] or [
        p
        for p in sorted(args.repo.glob(".env*"))
        if p.name != args.example and not p.name.endswith((".example", ".sample"))
    ]
    ctx = EnvContext(
        EnvFile.parse(example_path),
        [EnvFile.parse(p) for p in target_paths if p.exists()],
        CodeEnvScanner().scan(args.repo),
    )
    issues = EnvChecker(
        [
            MissingInTargetCheck(),
            UndeclaredUsageCheck(),
            UnusedDeclarationCheck(),
            ProductionSafetyCheck(),
        ]
    ).run(ctx)
    print(
        f"Compared: {', '.join(t.path.name for t in ctx.targets) or 'none (checked against the code only)'}\n"
    )
    print("| Check | Key | Location |\n|---|---|---|")
    for i in issues:
        print(f"| {i.check} | `{i.key}` | {i.where} |")
    return 1 if any(i.check != UnusedDeclarationCheck.name for i in issues) else 0


if __name__ == "__main__":
    sys.exit(main())
```

## Output format
```markdown
## Environment variable check
| Check | Key | Location | Suggested action |
(never include values)
```

## Constraints and notes
- Real `.env` files contain secrets. Read them only to check keys, and never put values in the conversation or in reports.
- Dynamic key references (`process.env[name]`) can't be detected.
- Unsafe values are detected heuristically (empty values, `localhost`, `changeme`, enabled DEBUG-type keys, etc.).

## Versioning (SemVer)
- MAJOR: incompatible changes to the output format or exit codes
- MINOR: new language patterns or checks
- PATCH: fixes to detection logic

| Version | Date | Changes |
|---|---|---|
| 1.0.0 | 2026-10-13 | Initial release (implemented by inference from the summary of an article) |
