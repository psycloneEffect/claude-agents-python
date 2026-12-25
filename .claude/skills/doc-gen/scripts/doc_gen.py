#!/usr/bin/env python3
"""doc-gen helper script: finds functions without doc comments and generates skeletons."""

from __future__ import annotations

import argparse
import ast
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path

__version__ = "1.0.0"
FENCE = "`" * 3  # Markdown code fence (built as a string so that it doesn't break this file's own fences)


@dataclass(frozen=True)
class DocTarget:
    name: str
    params: tuple[tuple[str, str | None], ...]  # (name, type)
    returns: str | None
    raises: tuple[str, ...]
    line: int
    indent: str


class TargetExtractor(ABC):
    @abstractmethod
    def extract(self, text: str) -> list[DocTarget]: ...


class PythonTargetExtractor(TargetExtractor):
    def extract(self, text: str) -> list[DocTarget]:
        out = []
        for node in ast.walk(ast.parse(text)):
            if (
                isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))
                and ast.get_docstring(node) is None
                and not node.name.startswith("_")
            ):
                out.append(self._target(node))
        return sorted(out, key=lambda t: t.line)

    @staticmethod
    def _target(node: ast.AST) -> DocTarget:
        indent = " " * (node.body[0].col_offset if node.body else node.col_offset + 4)
        if isinstance(node, ast.ClassDef):
            return DocTarget(node.name, (), None, (), node.lineno, indent)
        params = tuple(
            (a.arg, ast.unparse(a.annotation) if a.annotation else None)
            for a in node.args.args
            if a.arg not in ("self", "cls")
        )
        raises = tuple(
            sorted(
                {
                    ast.unparse(n.exc.func if isinstance(n.exc, ast.Call) else n.exc)
                    for n in ast.walk(node)
                    if isinstance(n, ast.Raise) and n.exc
                }
            )
        )
        returns = ast.unparse(node.returns) if node.returns else None
        return DocTarget(node.name, params, returns, raises, node.lineno, indent)


class ScriptTargetExtractor(TargetExtractor):
    _FN = re.compile(
        r"^(?P<indent>\s*)(?:export\s+)?(?:async\s+)?function\s+(?P<name>\w+)\s*\((?P<params>[^)]*)\)"
        r"(?:\s*:\s*(?P<ret>[^{]+))?"
    )

    def extract(self, text: str) -> list[DocTarget]:
        lines, out = text.splitlines(), []
        for i, line in enumerate(lines):
            m = self._FN.match(line)
            if not m or (i > 0 and lines[i - 1].strip().endswith("*/")):
                continue
            params = []
            for raw in filter(None, (p.strip() for p in m["params"].split(","))):
                name, _, typ = raw.partition(":")
                params.append(
                    (
                        name.strip().rstrip("?").split("=")[0].strip(),
                        typ.split("=")[0].strip() or None,
                    )
                )
            out.append(
                DocTarget(
                    m["name"],
                    tuple(params),
                    (m["ret"] or "").strip() or None,
                    (),
                    i + 1,
                    m["indent"],
                )
            )
        return out


class DocStyle(ABC):
    @abstractmethod
    def format(self, t: DocTarget) -> str: ...


class GoogleDocstring(DocStyle):
    def format(self, t: DocTarget) -> str:
        i = t.indent
        body = [f'{i}"""TODO: the purpose of {t.name} in one line.']
        if t.params:
            body += ["", f"{i}Args:"] + [
                f"{i}    {n}{f' ({ty})' if ty else ''}: TODO" for n, ty in t.params
            ]
        if t.returns and t.returns != "None":
            body += ["", f"{i}Returns:", f"{i}    {t.returns}: TODO"]
        if t.raises:
            body += ["", f"{i}Raises:"] + [f"{i}    {r}: TODO when it is raised" for r in t.raises]
        return "\n".join(body + [f'{i}"""'])


class NumpyDocstring(DocStyle):
    def format(self, t: DocTarget) -> str:
        i = t.indent
        body = [f'{i}"""TODO: the purpose of {t.name} in one line.']
        if t.params:
            body += ["", f"{i}Parameters", f"{i}----------"]
            for n, ty in t.params:
                body += [f"{i}{n} : {ty or 'TODO'}", f"{i}    TODO"]
        if t.returns and t.returns != "None":
            body += ["", f"{i}Returns", f"{i}-------", f"{i}{t.returns}", f"{i}    TODO"]
        if t.raises:
            body += ["", f"{i}Raises", f"{i}------"] + [f"{i}{r}\n{i}    TODO" for r in t.raises]
        return "\n".join(body + [f'{i}"""'])


class JsDocStyle(DocStyle):
    def format(self, t: DocTarget) -> str:
        i = t.indent
        body = [f"{i}/**", f"{i} * TODO: the purpose of {t.name} in one line."]
        body += [f"{i} * @param {{{ty or '*'}}} {n} TODO" for n, ty in t.params]
        if t.returns and t.returns != "void":
            body.append(f"{i} * @returns {{{t.returns}}} TODO")
        return "\n".join(body + [f"{i} */"])


class DocGenerator:
    _EXTRACTORS = {
        ".py": PythonTargetExtractor,
        ".js": ScriptTargetExtractor,
        ".ts": ScriptTargetExtractor,
        ".jsx": ScriptTargetExtractor,
        ".tsx": ScriptTargetExtractor,
    }
    _PY_STYLES = {"google": GoogleDocstring, "numpy": NumpyDocstring}

    def __init__(self, py_style: str = "google") -> None:
        self.py_style = self._PY_STYLES[py_style]()
        self.js_style = JsDocStyle()

    def generate(self, path: Path) -> list[tuple[DocTarget, str]]:
        extractor_cls = self._EXTRACTORS.get(path.suffix)
        if extractor_cls is None:
            return []
        style = self.py_style if path.suffix == ".py" else self.js_style
        targets = extractor_cls().extract(path.read_text(encoding="utf-8"))
        return [(t, style.format(t)) for t in targets]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path)
    parser.add_argument("--style", choices=["google", "numpy"], default="google")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    files = (
        [args.target]
        if args.target.is_file()
        else sorted(
            p
            for p in args.target.rglob("*")
            if p.suffix in DocGenerator._EXTRACTORS
            and not {"node_modules", ".venv", ".git"} & set(p.parts)
        )
    )
    gen = DocGenerator(args.style)
    for path in files:
        for target, doc in gen.generate(path):
            print(f"### {path}:{target.line} `{target.name}`\n{FENCE}\n{doc}\n{FENCE}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
