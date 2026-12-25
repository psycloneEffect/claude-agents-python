---
name: edge-case-finder
description: Lists boundary values, error cases and exception patterns from a function's parameter types. Use for "find the boundary values", "edge cases" or "/edge-case-finder".
metadata:
  version: "1.0.0"
---

# edge-case-finder

## Overview
Mechanically lists typical boundary and invalid values for each type (empty, zero, negative, maximum, None, NaN, Unicode, etc.) from the type hints in a function signature. Claude adds boundaries specific to the function's spec and domain (e.g. age is 0 to 150, stock is non-negative).

## When to use
- Before designing tests, and together with `test-gen` for better coverage
- `/edge-case-finder <file> [function name]`

## Steps
1. Run the script below as `scripts/edge_case_finder.py` to get the cases that follow from the types.
2. Claude reads the implementation and adds these domain-specific cases.
   - Boundaries of branch conditions (for `if x > 10`: 10 and 11)
   - Failures of external dependencies (timeouts, empty responses, duplicate keys)
   - State-dependent cases (uninitialized, run twice, run concurrently)
3. Give each case its "expected behavior". Mark anything the spec doesn't settle as "to confirm"; don't decide it by guessing.
4. If needed, print them in `pytest.mark.parametrize` format (`--pytest`).

## Design (OOP)
```mermaid
classDiagram
    class EdgeCaseProvider {<<abstract>> +supports(type) bool +cases() list~EdgeCase~}
    EdgeCaseProvider <|-- IntProvider
    EdgeCaseProvider <|-- FloatProvider
    EdgeCaseProvider <|-- StrProvider
    EdgeCaseProvider <|-- CollectionProvider
    EdgeCaseProvider <|-- BoolProvider
    ProviderRegistry o-- EdgeCaseProvider
    EdgeCaseFinder --> ProviderRegistry
    EdgeCaseFinder --> ParamSpec
```
- **Registry + Strategy**: the provider for a type name is looked up in a registry. Custom types (such as `Money`) only need another registered provider.
- `Optional[...]` / `X | None` adds a `None` case and delegates to the inner type (**Decorator-style composition**).

## Implementation (helper script: scripts/edge_case_finder.py)
```python
#!/usr/bin/env python3
"""edge-case-finder helper script: lists boundary and invalid values from type hints."""

from __future__ import annotations

import argparse
import ast
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path

__version__ = "1.0.0"


@dataclass(frozen=True)
class EdgeCase:
    label: str
    value: str  # String that can be embedded as a Python expression
    category: str  # boundary / invalid / special


@dataclass(frozen=True)
class ParamSpec:
    name: str
    annotation: str | None

    @property
    def optional(self) -> bool:
        a = self.annotation or ""
        return a.startswith("Optional[") or "| None" in a or "None |" in a

    @property
    def base_type(self) -> str:
        a = self.annotation or ""
        if a.startswith("Optional[") and a.endswith("]"):
            a = a[len("Optional[") : -1]
        a = a.replace("| None", "").replace("None |", "").strip()
        return a.split("[")[0].split(".")[-1].lower()


class EdgeCaseProvider(ABC):
    type_names: frozenset[str]

    def supports(self, type_name: str) -> bool:
        return type_name in self.type_names

    @abstractmethod
    def cases(self) -> list[EdgeCase]: ...


class IntProvider(EdgeCaseProvider):
    type_names = frozenset({"int"})

    def cases(self) -> list[EdgeCase]:
        return [
            EdgeCase("zero", "0", "boundary"),
            EdgeCase("1", "1", "boundary"),
            EdgeCase("negative", "-1", "boundary"),
            EdgeCase("32-bit maximum", "2**31 - 1", "boundary"),
            EdgeCase("above the 32-bit maximum", "2**31", "boundary"),
            EdgeCase("64-bit minimum", "-(2**63)", "boundary"),
        ]


class FloatProvider(EdgeCaseProvider):
    type_names = frozenset({"float", "decimal"})

    def cases(self) -> list[EdgeCase]:
        return [
            EdgeCase("zero", "0.0", "boundary"),
            EdgeCase("negative zero", "-0.0", "special"),
            EdgeCase("NaN", "float('nan')", "special"),
            EdgeCase("infinity", "float('inf')", "special"),
            EdgeCase("rounding error", "0.1 + 0.2", "special"),
            EdgeCase("smallest value", "5e-324", "boundary"),
        ]


class StrProvider(EdgeCaseProvider):
    type_names = frozenset({"str"})

    def cases(self) -> list[EdgeCase]:
        return [
            EdgeCase("empty string", "''", "boundary"),
            EdgeCase("whitespace only", "'   '", "invalid"),
            EdgeCase("multibyte", "'日本語'", "special"),
            EdgeCase("emoji (surrogates)", "'👨‍👩‍👧'", "special"),
            EdgeCase("very long string", "'a' * 10_000", "boundary"),
            EdgeCase("control character", "'a\\x00b'", "invalid"),
            EdgeCase("injection string", '"\' OR 1=1 --"', "invalid"),
        ]


class BoolProvider(EdgeCaseProvider):
    type_names = frozenset({"bool"})

    def cases(self) -> list[EdgeCase]:
        return [EdgeCase("True", "True", "boundary"), EdgeCase("False", "False", "boundary")]


class CollectionProvider(EdgeCaseProvider):
    type_names = frozenset({"list", "tuple", "set", "dict", "sequence", "iterable", "mapping"})

    def cases(self) -> list[EdgeCase]:
        return [
            EdgeCase("empty", "[]", "boundary"),
            EdgeCase("one element", "[x]", "boundary"),
            EdgeCase("duplicate elements", "[x, x]", "special"),
            EdgeCase("many elements", "[x] * 100_000", "boundary"),
        ]


class ProviderRegistry:
    def __init__(self) -> None:
        self._providers: list[EdgeCaseProvider] = []

    def register(self, provider: EdgeCaseProvider) -> ProviderRegistry:
        self._providers.append(provider)
        return self

    def resolve(self, type_name: str) -> EdgeCaseProvider | None:
        return next((p for p in self._providers if p.supports(type_name)), None)

    @classmethod
    def default(cls) -> ProviderRegistry:
        reg = cls()
        for p in (
            IntProvider(),
            FloatProvider(),
            StrProvider(),
            BoolProvider(),
            CollectionProvider(),
        ):
            reg.register(p)
        return reg


class EdgeCaseFinder:
    def __init__(self, registry: ProviderRegistry) -> None:
        self.registry = registry

    def for_param(self, param: ParamSpec) -> list[EdgeCase]:
        provider = self.registry.resolve(param.base_type)
        cases = provider.cases() if provider else [EdgeCase("unknown type: consider manually", "...", "invalid")]
        if param.optional:
            cases = [EdgeCase("None", "None", "special"), *cases]
        return cases

    def for_function(
        self, node: ast.FunctionDef | ast.AsyncFunctionDef
    ) -> dict[str, list[EdgeCase]]:
        params = [
            ParamSpec(a.arg, ast.unparse(a.annotation) if a.annotation else None)
            for a in node.args.args
            if a.arg not in ("self", "cls")
        ]
        return {p.name: self.for_param(p) for p in params}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("function", nargs="?")
    parser.add_argument("--pytest", action="store_true", help="print in parametrize format")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    tree = ast.parse(args.source.read_text(encoding="utf-8"))
    finder = EdgeCaseFinder(ProviderRegistry.default())
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        if args.function and node.name != args.function:
            continue
        print(f"\n## {node.name}")
        for param, cases in finder.for_function(node).items():
            if args.pytest:
                rows = ",\n    ".join(f"pytest.param({c.value}, id={c.label!r})" for c in cases)
                print(f'@pytest.mark.parametrize("{param}", [\n    {rows},\n])')
            else:
                print(f"\n### Parameter `{param}`\n| Category | Case | Value |\n|---|---|---|")
                print("\n".join(f"| {c.category} | {c.label} | `{c.value}` |" for c in cases))
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## Output format
```markdown
## <function name>
| Parameter | Category | Case | Value | Expected behavior |
### Domain-specific cases (added by Claude)
| Case | Basis (code line) | Expected behavior |
```

## Constraints and notes
- Parameters without type hints are reported as "unknown type". Claude infers the type from the implementation.
- The list is only a set of candidates. Testing every combination is unrealistic, so prioritize the high-risk ones.

## Versioning (SemVer)
- MAJOR: incompatible changes to the output format
- MINOR: new providers (type support)
- PATCH: fixes to case values

| Version | Date | Changes |
|---|---|---|
| 1.0.0 | 2026-10-13 | Initial release (implemented by inference from the summary of an article) |
