---
name: refactor
description: Proposes refactorings such as removing duplication, splitting functions and reorganizing responsibilities. Use for "refactor this", "clean this up" or "/refactor".
metadata:
  version: "1.0.0"
---

# refactor

## Overview
Detects code smells (duplicated code, long functions, long parameter lists, large classes) and proposes improvements using the matching techniques from Martin Fowler's refactoring catalog. Preserving outward behavior comes first; changes that tests can't protect stay as proposals.

## When to use
- Preparing code before adding a feature, or after a review called it "hard to read"
- `/refactor <path>`

## Steps
1. Check whether the target has tests. If not, first propose characterization tests (tests that pin down current behavior) with `test-gen`.
2. Run the script below as `scripts/refactor_scan.py` to detect smells.
3. Claude sets priorities (code that changes often or has many bugs comes first).
4. One proposal = one technique = one commit. Show Before / After code.
5. Apply it after the user approves, and run the tests. Don't apply several techniques at once.

## Design (OOP)
```mermaid
classDiagram
    class Smell {+kind +location +detail}
    class SmellDetector {<<abstract>> +detect(ParsedModule) list~Smell~}
    SmellDetector <|-- DuplicateFunctionDetector
    SmellDetector <|-- LongFunctionDetector
    SmellDetector <|-- LongParameterListDetector
    SmellDetector <|-- LargeClassDetector
    class RefactoringCatalog {+techniques_for(kind) list~str~}
    RefactorAdvisor o-- SmellDetector
    RefactorAdvisor --> RefactoringCatalog
```
- Detection (`SmellDetector`) and remedies (`RefactoringCatalog`) are separate. The catalog is kept as data, so team-specific techniques are easy to add.
- Duplicates are found by comparing hashes of ASTs with normalized identifiers (this also catches copies that differ only in variable names).

## Implementation (helper script: scripts/refactor_scan.py)
```python
#!/usr/bin/env python3
"""refactor helper script: detects code smells and suggests refactoring techniques."""

from __future__ import annotations

import argparse
import ast
import hashlib
import sys
from abc import ABC, abstractmethod
from collections import defaultdict
from dataclasses import dataclass
from enum import Enum
from pathlib import Path

__version__ = "1.0.0"
FuncNode = ast.FunctionDef | ast.AsyncFunctionDef


class SmellKind(Enum):
    DUPLICATE = "Duplicate code"
    LONG_FUNCTION = "Long function"
    LONG_PARAMS = "Long parameter list"
    LARGE_CLASS = "Large class"


@dataclass(frozen=True)
class Smell:
    kind: SmellKind
    location: str
    detail: str


@dataclass(frozen=True)
class ParsedModule:
    path: Path
    tree: ast.Module

    def functions(self) -> list[FuncNode]:
        return [
            n for n in ast.walk(self.tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
        ]

    def classes(self) -> list[ast.ClassDef]:
        return [n for n in ast.walk(self.tree) if isinstance(n, ast.ClassDef)]


class SmellDetector(ABC):
    @abstractmethod
    def detect(self, modules: list[ParsedModule]) -> list[Smell]: ...


class _Normalizer(ast.NodeTransformer):
    """Normalizes identifiers and constants so that only the structure is compared."""

    def visit_Name(self, node: ast.Name) -> ast.AST:
        return ast.copy_location(ast.Name(id="_", ctx=node.ctx), node)

    def visit_arg(self, node: ast.arg) -> ast.AST:
        return ast.copy_location(ast.arg(arg="_", annotation=None), node)

    def visit_Constant(self, node: ast.Constant) -> ast.AST:
        return ast.copy_location(ast.Constant(value=type(node.value).__name__), node)


class DuplicateFunctionDetector(SmellDetector):
    def __init__(self, min_statements: int = 4) -> None:
        self.min_statements = min_statements

    def detect(self, modules: list[ParsedModule]) -> list[Smell]:
        buckets: dict[str, list[str]] = defaultdict(list)
        for mod in modules:
            for fn in mod.functions():
                if len(fn.body) < self.min_statements:
                    continue
                body = ast.Module(
                    body=[_Normalizer().visit(ast.parse(ast.unparse(s)).body[0]) for s in fn.body],
                    type_ignores=[],
                )
                digest = hashlib.sha1(ast.dump(body).encode(), usedforsecurity=False).hexdigest()
                buckets[digest].append(f"{mod.path}:{fn.lineno} {fn.name}")
        return [
            Smell(SmellKind.DUPLICATE, locs[0], "Same structure as: " + ", ".join(locs[1:]))
            for locs in buckets.values()
            if len(locs) > 1
        ]


class LongFunctionDetector(SmellDetector):
    def __init__(self, max_lines: int = 40) -> None:
        self.max_lines = max_lines

    def detect(self, modules: list[ParsedModule]) -> list[Smell]:
        out = []
        for mod in modules:
            for fn in mod.functions():
                n = (fn.end_lineno or fn.lineno) - fn.lineno + 1
                if n > self.max_lines:
                    out.append(
                        Smell(
                            SmellKind.LONG_FUNCTION, f"{mod.path}:{fn.lineno} {fn.name}", f"{n} lines"
                        )
                    )
        return out


class LongParameterListDetector(SmellDetector):
    def __init__(self, max_params: int = 5) -> None:
        self.max_params = max_params

    def detect(self, modules: list[ParsedModule]) -> list[Smell]:
        out = []
        for mod in modules:
            for fn in mod.functions():
                args = fn.args
                names = [
                    a.arg
                    for a in args.posonlyargs + args.args + args.kwonlyargs
                    if a.arg not in ("self", "cls")
                ]
                if len(names) > self.max_params:
                    out.append(
                        Smell(
                            SmellKind.LONG_PARAMS,
                            f"{mod.path}:{fn.lineno} {fn.name}",
                            f"{len(names)} parameters: {', '.join(names)}",
                        )
                    )
        return out


class LargeClassDetector(SmellDetector):
    def __init__(self, max_methods: int = 20, max_attrs: int = 15) -> None:
        self.max_methods, self.max_attrs = max_methods, max_attrs

    def detect(self, modules: list[ParsedModule]) -> list[Smell]:
        out = []
        for mod in modules:
            for cls in mod.classes():
                methods = [
                    n for n in cls.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
                ]
                attrs = {
                    t.attr
                    for n in ast.walk(cls)
                    if isinstance(n, ast.Assign)
                    for t in n.targets
                    if isinstance(t, ast.Attribute)
                    and isinstance(t.value, ast.Name)
                    and t.value.id == "self"
                }
                if len(methods) > self.max_methods or len(attrs) > self.max_attrs:
                    out.append(
                        Smell(
                            SmellKind.LARGE_CLASS,
                            f"{mod.path}:{cls.lineno} {cls.name}",
                            f"{len(methods)} methods / {len(attrs)} attributes",
                        )
                    )
        return out


class RefactoringCatalog:
    _CATALOG = {
        SmellKind.DUPLICATE: ["Extract Function", "Pull Up Method", "Form Template Method"],
        SmellKind.LONG_FUNCTION: [
            "Extract Function",
            "Replace Temp with Query",
            "Decompose Conditional",
        ],
        SmellKind.LONG_PARAMS: [
            "Introduce Parameter Object",
            "Preserve Whole Object",
            "Remove Flag Argument",
        ],
        SmellKind.LARGE_CLASS: [
            "Extract Class",
            "Extract Superclass",
            "Replace Type Code with Subclasses",
        ],
    }

    def techniques_for(self, kind: SmellKind) -> list[str]:
        return self._CATALOG.get(kind, [])


class RefactorAdvisor:
    def __init__(self, detectors: list[SmellDetector], catalog: RefactoringCatalog) -> None:
        self.detectors, self.catalog = detectors, catalog

    def advise(self, modules: list[ParsedModule]) -> list[tuple[Smell, list[str]]]:
        return [
            (s, self.catalog.techniques_for(s.kind))
            for d in self.detectors
            for s in d.detect(modules)
        ]


def load_modules(root: Path) -> list[ParsedModule]:
    files = (
        [root]
        if root.is_file()
        else sorted(
            p for p in root.rglob("*.py") if not {".venv", "venv", "node_modules"} & set(p.parts)
        )
    )
    mods = []
    for f in files:
        try:
            mods.append(ParsedModule(f, ast.parse(f.read_text(encoding="utf-8"))))
        except (SyntaxError, UnicodeDecodeError) as exc:
            print(f"skip {f}: {exc}", file=sys.stderr)
    return mods


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, nargs="?", default=Path("."))
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    advisor = RefactorAdvisor(
        [
            DuplicateFunctionDetector(),
            LongFunctionDetector(),
            LongParameterListDetector(),
            LargeClassDetector(),
        ],
        RefactoringCatalog(),
    )
    results = advisor.advise(load_modules(args.target))
    if not results:
        print("No smells were found.")
        return 0
    print("| Smell | Location | Details | Candidate techniques |\n|---|---|---|---|")
    for smell, techniques in results:
        print(
            f"| {smell.kind.value} | {smell.location} | {smell.detail} | {' / '.join(techniques)} |"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## Output format
```markdown
## Refactoring proposals
### 1. <technique>: <target>
- Smell / reason
- Before / After (code)
- Tests that protect the behavior
- Risks
```

## Constraints and notes
- Thresholds (40 lines, 5 parameters, etc.) are guidelines. Override them if the team has its own.
- Changing the signature of a public API is a breaking change. Always state the impact on callers.
- Requires Python 3.10 or later (uses `X | Y` type aliases and the `usedforsecurity` argument).

## Versioning (SemVer)
- MAJOR: incompatible changes to the output format or default thresholds
- MINOR: new detectors or catalog entries
- PATCH: fixes to detection logic

| Version | Date | Changes |
|---|---|---|
| 1.0.0 | 2026-10-13 | Initial release (implemented by inference from the summary of an article) |
