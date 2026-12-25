---
name: naming-review
description: Checks that naming conventions (camelCase / snake_case / PascalCase / UPPER_SNAKE) are applied consistently. Use for "check the naming" or "/naming-review".
metadata:
  version: "1.0.0"
---

# naming-review

## Overview
Checks whether the names of functions, variables, classes and constants follow each language's conventions. A script detects convention violations mechanically; Claude judges whether names make sense (vague names such as `data`, `tmp` or `flag`).

## When to use
- When naming feels inconsistent, or when reviewing code from a new team member
- `/naming-review [path]`

## Steps
1. If the project has its own conventions (`naming.md` or lint settings), read them and override the policy.
2. Run the script below as `scripts/naming_review.py` (Python / JS / TS).
3. Claude also checks for vague names, inconsistent abbreviations (`usr`/`user`), boolean prefixes (`is`/`has`), and singular / plural mismatches.
4. Present rename suggestions with their impact (number of references). State that renaming a public API is a breaking change.

## Design (OOP)
```mermaid
classDiagram
    class NamingConvention {<<abstract>> +matches(name) bool +convert(name) str}
    NamingConvention <|-- SnakeCase
    NamingConvention <|-- CamelCase
    NamingConvention <|-- PascalCase
    NamingConvention <|-- UpperSnakeCase
    class SymbolExtractor {<<abstract>> +extract(text) list~Symbol~}
    SymbolExtractor <|-- PythonExtractor
    SymbolExtractor <|-- ScriptExtractor
    NamingPolicy --> NamingConvention
    NamingChecker --> NamingPolicy
    NamingChecker --> SymbolExtractor
```
- **Strategy**: conventions (`NamingConvention`) and extraction (`SymbolExtractor`) can be swapped independently.
- `NamingPolicy` holds the mapping from symbol kind to convention and absorbs differences between languages and team conventions.
- Convention classes also generate suggested fixes with `convert()`.

## Implementation (helper script: scripts/naming_review.py)
```python
#!/usr/bin/env python3
"""naming-review helper script: detects naming convention violations and suggests fixes."""

from __future__ import annotations

import argparse
import ast
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from enum import Enum
from pathlib import Path

__version__ = "1.0.0"


class Kind(Enum):
    FUNCTION = "function"
    VARIABLE = "variable"
    CLASS = "class"
    CONSTANT = "constant"


@dataclass(frozen=True)
class Symbol:
    name: str
    kind: Kind
    line: int


def split_words(name: str) -> list[str]:
    name = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", name.strip("_"))
    return [w.lower() for w in re.split(r"[_\W]+", name) if w]


class NamingConvention(ABC):
    label: str
    pattern: re.Pattern[str]

    def matches(self, name: str) -> bool:
        return bool(self.pattern.fullmatch(name.lstrip("_")))

    @abstractmethod
    def convert(self, name: str) -> str: ...


class SnakeCase(NamingConvention):
    label, pattern = "snake_case", re.compile(r"[a-z][a-z0-9]*(_[a-z0-9]+)*")

    def convert(self, name: str) -> str:
        return "_".join(split_words(name))


class CamelCase(NamingConvention):
    label, pattern = "camelCase", re.compile(r"[a-z][a-zA-Z0-9]*")

    def convert(self, name: str) -> str:
        w = split_words(name)
        return w[0] + "".join(x.capitalize() for x in w[1:]) if w else name


class PascalCase(NamingConvention):
    label, pattern = "PascalCase", re.compile(r"[A-Z][a-zA-Z0-9]*")

    def convert(self, name: str) -> str:
        return "".join(x.capitalize() for x in split_words(name))


class UpperSnakeCase(NamingConvention):
    label, pattern = "UPPER_SNAKE_CASE", re.compile(r"[A-Z][A-Z0-9]*(_[A-Z0-9]+)*")

    def convert(self, name: str) -> str:
        return "_".join(split_words(name)).upper()


class NamingPolicy:
    def __init__(self, rules: dict[Kind, NamingConvention]) -> None:
        self.rules = rules

    @classmethod
    def python(cls) -> NamingPolicy:
        return cls(
            {
                Kind.FUNCTION: SnakeCase(),
                Kind.VARIABLE: SnakeCase(),
                Kind.CLASS: PascalCase(),
                Kind.CONSTANT: UpperSnakeCase(),
            }
        )

    @classmethod
    def script(cls) -> NamingPolicy:
        return cls(
            {
                Kind.FUNCTION: CamelCase(),
                Kind.VARIABLE: CamelCase(),
                Kind.CLASS: PascalCase(),
                Kind.CONSTANT: UpperSnakeCase(),
            }
        )


class SymbolExtractor(ABC):
    @abstractmethod
    def extract(self, text: str) -> list[Symbol]: ...


class PythonExtractor(SymbolExtractor):
    def extract(self, text: str) -> list[Symbol]:
        tree = ast.parse(text)
        symbols: list[Symbol] = []
        for node in ast.walk(tree):
            if isinstance(
                node, (ast.FunctionDef, ast.AsyncFunctionDef)
            ) and not node.name.startswith("__"):
                symbols.append(Symbol(node.name, Kind.FUNCTION, node.lineno))
            elif isinstance(node, ast.ClassDef):
                symbols.append(Symbol(node.name, Kind.CLASS, node.lineno))
        for node in tree.body:  # All-uppercase names at module level count as constants
            if isinstance(node, ast.Assign):
                for t in node.targets:
                    if isinstance(t, ast.Name):
                        kind = Kind.CONSTANT if t.id.isupper() else Kind.VARIABLE
                        symbols.append(Symbol(t.id, kind, node.lineno))
        return symbols


class ScriptExtractor(SymbolExtractor):
    _PATTERNS = [
        (re.compile(r"\bfunction\s+([A-Za-z_$][\w$]*)"), Kind.FUNCTION),
        (re.compile(r"\bclass\s+([A-Za-z_$][\w$]*)"), Kind.CLASS),
        (re.compile(r"\b(?:let|var)\s+([A-Za-z_$][\w$]*)"), Kind.VARIABLE),
        (re.compile(r"\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\("), Kind.FUNCTION),
        (re.compile(r"\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*(?!(?:async\s*)?\()"), Kind.VARIABLE),
    ]

    def extract(self, text: str) -> list[Symbol]:
        out = []
        for no, line in enumerate(text.splitlines(), 1):
            for regex, kind in self._PATTERNS:
                for m in regex.finditer(line):
                    name = m.group(1)
                    actual = Kind.CONSTANT if kind is Kind.VARIABLE and name.isupper() else kind
                    out.append(Symbol(name, actual, no))
        return out


@dataclass(frozen=True)
class Violation:
    path: Path
    symbol: Symbol
    expected: str
    suggestion: str


class NamingChecker:
    _BY_SUFFIX = {
        ".py": (PythonExtractor, NamingPolicy.python),
        **{s: (ScriptExtractor, NamingPolicy.script) for s in (".js", ".jsx", ".ts", ".tsx")},
    }

    def check(self, path: Path) -> list[Violation]:
        if path.suffix not in self._BY_SUFFIX:
            return []
        extractor_cls, policy_factory = self._BY_SUFFIX[path.suffix]
        policy = policy_factory()
        try:
            symbols = extractor_cls().extract(path.read_text(encoding="utf-8"))
        except (SyntaxError, UnicodeDecodeError):
            return []
        out = []
        for s in symbols:
            conv = policy.rules[s.kind]
            if not conv.matches(s.name):
                out.append(Violation(path, s, conv.label, conv.convert(s.name)))
        return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, nargs="?", default=Path("."))
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    files = (
        [args.target]
        if args.target.is_file()
        else sorted(
            p
            for p in args.target.rglob("*")
            if p.is_file() and not {"node_modules", ".venv", ".git"} & set(p.parts)
        )
    )
    violations = [v for f in files for v in NamingChecker().check(f)]
    if not violations:
        print("No naming convention violations were found.")
        return 0
    print("| Location | Kind | Name | Expected convention | Suggested fix |\n|---|---|---|---|---|")
    for v in violations:
        print(
            f"| {v.path}:{v.symbol.line} | {v.symbol.kind.value} | `{v.symbol.name}` | {v.expected} | `{v.suggestion}` |"
        )
    return 1


if __name__ == "__main__":
    sys.exit(main())
```

## Output format
```markdown
## Naming review
### Convention violations
| Location | Kind | Name | Expected convention | Suggested fix | References |
### Suggestions for clearer names
| Name | Problem | Suggestion |
```

## Constraints and notes
- JS/TS symbols are extracted with regular expressions, so destructuring, decorators, type aliases and so on aren't covered. If you need rigor, also use ESLint's `@typescript-eslint/naming-convention`.
- Names that come from external libraries (such as keys in API responses) don't count as violations.

## Versioning (SemVer)
- MAJOR: changes to the default conventions; incompatible changes to the output format
- MINOR: new languages or symbol kinds
- PATCH: fixes to extraction or judgment errors

| Version | Date | Changes |
|---|---|---|
| 1.0.0 | 2026-10-13 | Initial release (implemented by inference from the summary of an article) |
