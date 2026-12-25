#!/usr/bin/env python3
"""code-review helper script: statically analyzes Python source and prints findings as Markdown."""

from __future__ import annotations

import argparse
import ast
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from enum import Enum
from pathlib import Path

__version__ = "1.1.0"
EXCLUDE_DIRS = {".git", ".venv", "venv", "node_modules", "__pycache__", "build", "dist"}


class Severity(Enum):
    HIGH = "High"
    MEDIUM = "Medium"
    LOW = "Low"


class Category(Enum):
    READABILITY = "Readability"
    SECURITY = "Security"
    PERFORMANCE = "Performance"


@dataclass(frozen=True)
class Finding:
    rule_id: str
    category: Category
    severity: Severity
    path: Path
    line: int
    message: str


@dataclass(frozen=True)
class SourceFile:
    path: Path
    text: str
    tree: ast.AST

    @classmethod
    def load(cls, path: Path) -> SourceFile:
        text = path.read_text(encoding="utf-8")
        return cls(path, text, ast.parse(text, filename=str(path)))


class Rule(ABC):
    rule_id: str
    category: Category
    severity: Severity

    @abstractmethod
    def check(self, src: SourceFile) -> list[Finding]: ...

    def _finding(self, src: SourceFile, line: int, message: str) -> Finding:
        return Finding(self.rule_id, self.category, self.severity, src.path, line, message)


class LongFunctionRule(Rule):
    rule_id, category, severity = "CR001", Category.READABILITY, Severity.MEDIUM

    def __init__(self, max_lines: int = 50) -> None:
        self.max_lines = max_lines

    def check(self, src: SourceFile) -> list[Finding]:
        out = []
        for node in ast.walk(src.tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                length = (node.end_lineno or node.lineno) - node.lineno + 1
                if length > self.max_lines:
                    out.append(
                        self._finding(
                            src,
                            node.lineno,
                            f"Function `{node.name}` is {length} lines long (limit {self.max_lines}). Consider splitting it",
                        )
                    )
        return out


class DeepNestingRule(Rule):
    rule_id, category, severity = "CR002", Category.READABILITY, Severity.LOW
    _BLOCKS = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.With, ast.AsyncWith, ast.Try)
    _SCOPES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)

    def __init__(self, max_depth: int = 4) -> None:
        self.max_depth = max_depth

    def check(self, src: SourceFile) -> list[Finding]:
        out: list[Finding] = []
        self._visit(src, src.tree, 0, out)
        return out

    def _visit(self, src: SourceFile, node: ast.AST, depth: int, out: list[Finding]) -> None:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, self._SCOPES):
                self._visit(src, child, 0, out)
                continue
            d = depth + 1 if isinstance(child, self._BLOCKS) else depth
            if d > self.max_depth:
                out.append(
                    self._finding(
                        src,
                        child.lineno,
                        f"Nesting is {d} levels deep (limit {self.max_depth}). Consider early returns",
                    )
                )
                continue
            self._visit(src, child, d, out)


class HardcodedSecretRule(Rule):
    rule_id, category, severity = "CR003", Category.SECURITY, Severity.HIGH
    _PATTERN = re.compile(
        r"""(password|passwd|secret|api_?key|token)\s*=\s*["'][^"']{6,}["']""", re.IGNORECASE
    )

    def check(self, src: SourceFile) -> list[Finding]:
        return [
            self._finding(src, no, "Possible hard-coded secret. Move it to an environment variable or a secret manager")
            for no, line in enumerate(src.text.splitlines(), 1)
            if self._PATTERN.search(line)
        ]


class NestedLoopRule(Rule):
    rule_id, category, severity = "CR004", Category.PERFORMANCE, Severity.LOW
    _LOOPS = (ast.For, ast.AsyncFor, ast.While)

    def check(self, src: SourceFile) -> list[Finding]:
        out = []
        for outer in ast.walk(src.tree):
            if isinstance(outer, self._LOOPS):
                for inner in ast.walk(outer):
                    if inner is not outer and isinstance(inner, self._LOOPS):
                        out.append(
                            self._finding(
                                src, inner.lineno, "Nested loops. Consider a dict/set to make this O(n)"
                            )
                        )
                        break
        return out


class CodeReviewer:
    def __init__(self, rules: list[Rule]) -> None:
        self.rules = rules

    def review(self, paths: list[Path]) -> list[Finding]:
        findings: list[Finding] = []
        for path in paths:
            try:
                src = SourceFile.load(path)
            except (SyntaxError, UnicodeDecodeError) as exc:
                print(f"skip {path}: {exc}", file=sys.stderr)
                continue
            for rule in self.rules:
                findings.extend(rule.check(src))
        order = list(Severity)
        return sorted(findings, key=lambda f: (order.index(f.severity), str(f.path), f.line))


class MarkdownReporter:
    def render(self, findings: list[Finding]) -> str:
        if not findings:
            return "No findings were detected mechanically."
        rows = ["| Severity | Aspect | Location | Rule | Details |", "|---|---|---|---|---|"]
        rows += [
            f"| {f.severity.value} | {f.category.value} | {f.path}:{f.line} | {f.rule_id} | {f.message} |"
            for f in findings
        ]
        return "\n".join(rows)


def collect(target: Path) -> list[Path]:
    if target.is_file():
        return [target]
    return sorted(p for p in target.rglob("*.py") if not EXCLUDE_DIRS & set(p.parts))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, nargs="?", default=Path("."))
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    reviewer = CodeReviewer(
        [LongFunctionRule(), DeepNestingRule(), HardcodedSecretRule(), NestedLoopRule()]
    )
    findings = reviewer.review(collect(args.target))
    print(MarkdownReporter().render(findings))
    return 1 if any(f.severity is Severity.HIGH for f in findings) else 0


if __name__ == "__main__":
    sys.exit(main())
