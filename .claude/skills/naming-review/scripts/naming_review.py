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
