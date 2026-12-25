---
name: test-gen
description: Generates unit tests for functions and classes. Use for "write tests", "generate unit tests" or "/test-gen".
metadata:
  version: "1.0.0"
---

# test-gen

## Overview
Analyzes the signatures of a module's functions and classes and generates a test skeleton mechanically (file layout, test function names, parametrization). Claude reads the spec and fills in expected values and mock design. Generating the skeleton mechanically keeps the format of the tests consistent.

## When to use
- Writing tests for new functions or classes, adding tests to untested legacy code
- `/test-gen <file> [--framework pytest]`

## Steps
1. Check the project's test framework and where tests go (`pyproject.toml` / `pytest.ini` / existing `tests/`).
2. Run the script below as `scripts/test_gen.py` to generate a skeleton.
3. Claude implements each test. The minimum:
   - At least one happy path / boundary values (with `edge-case-finder` if available) / error cases (exceptions raised)
   - Replace external I/O (DB, HTTP, time, randomness) with mocks or fakes
4. If there is an `example_output.md` (an example of the expected tests), match its format.
5. Run the tests. If one fails, check the spec with the user before changing the expected value or the implementation.

## Design (OOP)
```mermaid
classDiagram
    class ModuleInspector {+inspect(path) ModuleSpec}
    class ModuleSpec {+functions +classes}
    class FunctionSpec {+name +params +returns +raises}
    class TestTemplate {<<abstract>> +render(ModuleSpec) str}
    TestTemplate <|-- PytestTemplate
    TestTemplate <|-- UnittestTemplate
    TestGenerator --> ModuleInspector
    TestGenerator --> TestTemplate
    ModuleSpec o-- FunctionSpec
    ModuleSpec o-- ClassSpec
```
- **Template Method**: `TestTemplate.render()` sets the overall structure; subclasses implement the header and how each test is written.
- Analysis (`ModuleInspector`) and output (`TestTemplate`) are separate, so adding a framework doesn't touch the analysis.

## Implementation (helper script: scripts/test_gen.py)
```python
#!/usr/bin/env python3
"""test-gen helper script: generates test skeletons from a Python module."""

from __future__ import annotations

import argparse
import ast
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path

__version__ = "1.0.0"


@dataclass(frozen=True)
class FunctionSpec:
    name: str
    params: tuple[str, ...]
    returns: str | None
    raises: tuple[str, ...]
    is_async: bool


@dataclass
class ClassSpec:
    name: str
    methods: list[FunctionSpec] = field(default_factory=list)


@dataclass
class ModuleSpec:
    module: str
    functions: list[FunctionSpec] = field(default_factory=list)
    classes: list[ClassSpec] = field(default_factory=list)


class ModuleInspector:
    def inspect(self, path: Path) -> ModuleSpec:
        tree = ast.parse(path.read_text(encoding="utf-8"))
        spec = ModuleSpec(module=path.stem)
        for node in tree.body:
            if isinstance(
                node, (ast.FunctionDef, ast.AsyncFunctionDef)
            ) and not node.name.startswith("_"):
                spec.functions.append(self._function(node))
            elif isinstance(node, ast.ClassDef) and not node.name.startswith("_"):
                cls = ClassSpec(node.name)
                for item in node.body:
                    if isinstance(
                        item, (ast.FunctionDef, ast.AsyncFunctionDef)
                    ) and not item.name.startswith("_"):
                        cls.methods.append(self._function(item))
                spec.classes.append(cls)
        return spec

    @staticmethod
    def _function(node: ast.FunctionDef | ast.AsyncFunctionDef) -> FunctionSpec:
        params = tuple(a.arg for a in node.args.args if a.arg not in ("self", "cls"))
        raises = tuple(
            sorted(
                {
                    ast.unparse(n.exc.func if isinstance(n.exc, ast.Call) else n.exc)
                    for n in ast.walk(node)
                    if isinstance(n, ast.Raise) and n.exc is not None
                }
            )
        )
        returns = ast.unparse(node.returns) if node.returns else None
        return FunctionSpec(
            node.name, params, returns, raises, isinstance(node, ast.AsyncFunctionDef)
        )


class TestTemplate(ABC):
    def render(self, spec: ModuleSpec) -> str:  # Template Method
        parts = [self.header(spec)]
        parts += [self.function_test(f, None) for f in spec.functions]
        for cls in spec.classes:
            parts.append(self.class_open(cls))
            parts += [self.function_test(m, cls) for m in cls.methods]
        return "\n\n".join(parts) + "\n"

    @abstractmethod
    def header(self, spec: ModuleSpec) -> str: ...

    @abstractmethod
    def class_open(self, cls: ClassSpec) -> str: ...

    @abstractmethod
    def function_test(self, fn: FunctionSpec, owner: ClassSpec | None) -> str: ...


class PytestTemplate(TestTemplate):
    def header(self, spec: ModuleSpec) -> str:
        names = [f.name for f in spec.functions] + [c.name for c in spec.classes]
        imports = (
            f"from {spec.module} import {', '.join(names)}" if names else f"import {spec.module}"
        )
        return f'"""Tests for {spec.module} (generated by test-gen {__version__})."""\nimport pytest\n\n{imports}'

    def class_open(self, cls: ClassSpec) -> str:
        return (
            f"class Test{cls.name}:\n    @pytest.fixture\n    def sut(self):\n"
            f"        return {cls.name}()  # TODO: inject fakes for the dependencies"
        )

    def function_test(self, fn: FunctionSpec, owner: ClassSpec | None) -> str:
        ind = "    " if owner else ""
        self_arg = "self, sut, " if owner else ""
        target = f"sut.{fn.name}" if owner else fn.name
        call = f"{'await ' if fn.is_async else ''}{target}({', '.join(fn.params)})"
        deco = f"{ind}@pytest.mark.asyncio\n" if fn.is_async else ""
        kw = "async def" if fn.is_async else "def"
        params = ", ".join(fn.params) or "dummy"
        lines = [
            f'{ind}@pytest.mark.parametrize("{params}, expected", [',
            f'{ind}    pytest.param(..., ..., id="normal"),  # TODO: happy path',
            f"{ind}])",
            f"{deco}{ind}{kw} test_{fn.name}_returns_expected({self_arg}{params}, expected):",
            f"{ind}    assert {call} == expected"
            + (f"  # Returns: {fn.returns}" if fn.returns else ""),
        ]
        for exc in fn.raises:
            lines += [
                "",
                f"{deco}{ind}{kw} test_{fn.name}_raises_{exc.split('.')[-1].lower()}({self_arg.rstrip(', ')}):",
                f"{ind}    with pytest.raises({exc}):",
                f"{ind}        {call.replace('(' + ', '.join(fn.params) + ')', '(...)')}  # TODO: input that raises the exception",
            ]
        return "\n".join(lines)


class TestGenerator:
    TEMPLATES: dict[str, type[TestTemplate]] = {"pytest": PytestTemplate}

    def __init__(self, framework: str = "pytest") -> None:
        if framework not in self.TEMPLATES:
            raise ValueError(f"Unsupported framework: {framework}")
        self.template = self.TEMPLATES[framework]()
        self.inspector = ModuleInspector()

    def generate(self, path: Path) -> str:
        return self.template.render(self.inspector.inspect(path))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--framework", default="pytest", choices=sorted(TestGenerator.TEMPLATES))
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    print(TestGenerator(args.framework).generate(args.source))
    return 0


if __name__ == "__main__":
    sys.exit(main())
```
> `UnittestTemplate` in the diagram shows an extension point and isn't implemented in v1.0.0. To add it, subclass `TestTemplate` and register it in `TEMPLATES` (a MINOR release).

## Output format
- A complete test file that can be placed as `tests/test_<module>.py`
- Followed by, in Markdown, a "Cases covered" list and "Cases deliberately left out, and why"

## Constraints and notes
- The script's output is a skeleton containing `...` / `TODO`. It can't be run as it is.
- Asynchronous tests assume `pytest-asyncio`.
- Don't use the implementation's current behavior as the expected value (that locks bugs in as spec).

## Versioning (SemVer)
- MAJOR: incompatible changes to the generated file structure or test naming
- MINOR: new frameworks
- PATCH: fixes to generated code

| Version | Date | Changes |
|---|---|---|
| 1.0.0 | 2026-10-13 | Initial release (implemented by inference from the summary of an article) |
