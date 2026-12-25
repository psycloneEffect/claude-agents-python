#!/usr/bin/env python3
"""perf-review helper script: detects N+1 queries, nested loops and inefficient patterns."""

from __future__ import annotations

import argparse
import ast
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path

__version__ = "1.0.0"
LOOP_TYPES = (
    ast.For,
    ast.AsyncFor,
    ast.While,
    ast.ListComp,
    ast.SetComp,
    ast.DictComp,
    ast.GeneratorExp,
)


@dataclass(frozen=True)
class Issue:
    rule_id: str
    path: Path
    line: int
    message: str
    complexity_hint: str


class ModuleContext:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.text = path.read_text(encoding="utf-8")
        self.tree = ast.parse(self.text, filename=str(path))

    @cached_property
    def loops(self) -> list[ast.AST]:
        return [n for n in ast.walk(self.tree) if isinstance(n, LOOP_TYPES)]


class PerfRule(ABC):
    rule_id: str

    @abstractmethod
    def check(self, ctx: ModuleContext) -> list[Issue]: ...


class QueryInLoopRule(PerfRule):
    """Database access inside a loop (possible N+1)."""

    rule_id = "PR001"
    QUERY_ATTRS = {
        "get",
        "filter",
        "all",
        "first",
        "execute",
        "query",
        "fetchone",
        "fetchall",
        "find",
        "find_one",
        "findOne",
        "findUnique",
        "scalar",
        "scalars",
    }

    def check(self, ctx: ModuleContext) -> list[Issue]:
        issues, seen = [], set()
        for loop in ctx.loops:
            for node in ast.walk(loop):
                if (
                    isinstance(node, ast.Call)
                    and isinstance(node.func, ast.Attribute)
                    and node.func.attr in self.QUERY_ATTRS
                    and node.lineno not in seen
                    and self._looks_like_db(node.func)
                ):
                    seen.add(node.lineno)
                    issues.append(
                        Issue(
                            self.rule_id,
                            ctx.path,
                            node.lineno,
                            f"`.{node.func.attr}()` is called inside a loop (possible N+1)",
                            "O(n) queries → O(1) with a bulk fetch",
                        )
                    )
        return issues

    @staticmethod
    def _looks_like_db(func: ast.Attribute) -> bool:
        text = ast.unparse(func.value).lower()
        return any(
            k in text for k in ("objects", "session", "cursor", "db", "repo", "query", "model")
        )


class NestedLoopRule(PerfRule):
    rule_id = "PR002"

    def check(self, ctx: ModuleContext) -> list[Issue]:
        issues = []
        for outer in ctx.loops:
            if not isinstance(outer, (ast.For, ast.AsyncFor)):
                continue
            for inner in ast.walk(outer):
                if inner is not outer and isinstance(inner, (ast.For, ast.AsyncFor)):
                    issues.append(
                        Issue(
                            self.rule_id,
                            ctx.path,
                            inner.lineno,
                            "Nested loops. If the inner one is a search, index it with a dict/set",
                            "O(n*m) → O(n+m)",
                        )
                    )
                    break
        return issues


class StringConcatInLoopRule(PerfRule):
    rule_id = "PR003"

    def check(self, ctx: ModuleContext) -> list[Issue]:
        issues, seen = [], set()  # Nested loops see the same statement several times, so drop duplicates
        for loop in ctx.loops:
            for node in ast.walk(loop):
                if (
                    isinstance(node, ast.AugAssign)
                    and isinstance(node.op, ast.Add)
                    and isinstance(node.value, (ast.JoinedStr, ast.Constant))
                    and isinstance(getattr(node.value, "value", ""), str)
                    and node.lineno not in seen
                ):
                    seen.add(node.lineno)
                    issues.append(
                        Issue(
                            self.rule_id,
                            ctx.path,
                            node.lineno,
                            "String += inside a loop. Collect into a list and use ''.join()",
                            "Worst case O(n^2) → O(n)",
                        )
                    )
        return issues


class SelectStarRule(PerfRule):
    rule_id = "PR004"
    _RE = re.compile(r"SELECT\s+\*", re.IGNORECASE)

    def check(self, ctx: ModuleContext) -> list[Issue]:
        return [
            Issue(
                self.rule_id,
                ctx.path,
                no,
                "SELECT * transfers unneeded columns and prevents covering indexes",
                "Less data transferred",
            )
            for no, line in enumerate(ctx.text.splitlines(), 1)
            if self._RE.search(line)
        ]


class PerfAnalyzer:
    def __init__(self, rules: list[PerfRule]) -> None:
        self.rules = rules

    def analyze(self, paths: list[Path]) -> list[Issue]:
        issues: list[Issue] = []
        for path in paths:
            try:
                ctx = ModuleContext(path)
            except (SyntaxError, UnicodeDecodeError) as exc:
                print(f"skip {path}: {exc}", file=sys.stderr)
                continue
            for rule in self.rules:
                issues.extend(rule.check(ctx))
        return sorted(issues, key=lambda i: (str(i.path), i.line))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, nargs="?", default=Path("."))
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    paths = (
        [args.target]
        if args.target.is_file()
        else sorted(
            p
            for p in args.target.rglob("*.py")
            if not {".venv", "venv", "node_modules"} & set(p.parts)
        )
    )
    analyzer = PerfAnalyzer(
        [QueryInLoopRule(), NestedLoopRule(), StringConcatInLoopRule(), SelectStarRule()]
    )
    issues = analyzer.analyze(paths)
    if not issues:
        print("No findings from pattern detection.")
        return 0
    print("| Location | Rule | Details | Complexity |\n|---|---|---|---|")
    for i in issues:
        print(f"| {i.path}:{i.line} | {i.rule_id} | {i.message} | {i.complexity_hint} |")
    return 0


if __name__ == "__main__":
    sys.exit(main())
