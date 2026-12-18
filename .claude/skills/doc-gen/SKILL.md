---
name: doc-gen
description: JSDoc / TSDoc / docstring を生成する。「ドキュメントコメントを書いて」「docstring 追加」「/doc-gen」で使用。
metadata:
  version: "1.0.0"
---

# doc-gen

## 概要
ドキュメントコメントのない関数・クラスを検出し、シグネチャから docstring / JSDoc / TSDoc の骨組みを生成する。説明文（何をするか、なぜ必要か）は Claude が実装を読んで書く。形式の統一はスクリプト、内容の正確さは Claude が担う。

## 使うタイミング
- 公開 API のドキュメント整備、ドキュメント未記載の関数の一括補完
- `/doc-gen <パス> [--style google|numpy]`

## 手順
1. プロジェクトの既存スタイルを確認する（Google / NumPy / Sphinx、JSDoc / TSDoc）。既存スタイルが最優先。
2. 下記スクリプトを `scripts/doc_gen.py` として実行し、未記載箇所と骨組みを得る（Python / JS / TS）。
3. Claude が各骨組みの `TODO` を埋める。
   - 1 行目: 何をするか（動詞で始める、実装の言い換えにしない）
   - 引数の単位・許容範囲、戻り値の意味、送出する例外、副作用
4. ファイルへ挿入し、差分をユーザーに提示する。既存のコメントは上書きしない。

## 設計（OOP）
```mermaid
classDiagram
    class DocTarget {+name +params +returns +raises +line +indent}
    class TargetExtractor {<<abstract>> +extract(text) list~DocTarget~}
    TargetExtractor <|-- PythonTargetExtractor
    TargetExtractor <|-- ScriptTargetExtractor
    class DocStyle {<<abstract>> +format(DocTarget) str}
    DocStyle <|-- GoogleDocstring
    DocStyle <|-- NumpyDocstring
    DocStyle <|-- JsDocStyle
    DocGenerator --> TargetExtractor
    DocGenerator --> DocStyle
```
- 抽出（言語依存）と整形（スタイル依存）を別階層にし、言語 × スタイルの組み合わせ爆発を防ぐ（**Bridge 的分離**）。

## 実装（補助スクリプト: scripts/doc_gen.py）
```python
#!/usr/bin/env python3
"""doc-gen 補助スクリプト: ドキュメントコメント未記載の関数を検出し骨組みを生成する。"""

from __future__ import annotations

import argparse
import ast
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path

__version__ = "1.0.0"
FENCE = "`" * 3  # Markdown のコードフェンス（本ファイルのフェンスを壊さないよう文字列で生成）


@dataclass(frozen=True)
class DocTarget:
    name: str
    params: tuple[tuple[str, str | None], ...]  # (名前, 型)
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
        body = [f'{i}"""TODO: {t.name} の目的を 1 行で。']
        if t.params:
            body += ["", f"{i}Args:"] + [
                f"{i}    {n}{f' ({ty})' if ty else ''}: TODO" for n, ty in t.params
            ]
        if t.returns and t.returns != "None":
            body += ["", f"{i}Returns:", f"{i}    {t.returns}: TODO"]
        if t.raises:
            body += ["", f"{i}Raises:"] + [f"{i}    {r}: TODO 送出条件" for r in t.raises]
        return "\n".join(body + [f'{i}"""'])


class NumpyDocstring(DocStyle):
    def format(self, t: DocTarget) -> str:
        i = t.indent
        body = [f'{i}"""TODO: {t.name} の目的を 1 行で。']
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
        body = [f"{i}/**", f"{i} * TODO: {t.name} の目的を 1 行で。"]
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
```

## 出力フォーマット
- 挿入後のファイル差分（unified diff）
- 末尾に「追記した関数 n 件 / 仕様不明で要確認の項目」

## 制約・注意
- JS/TS は `function` 宣言のみ抽出（アロー関数・クラスメソッドは Claude が目視で補完）。正確さが必要なら TypeScript Compiler API ベースのツールを検討。
- 実装と矛盾する説明を書かない。不明点は推測せず `TODO(要確認)` として残す。

## バージョン管理（SemVer）
- MAJOR: デフォルトスタイルの変更、出力形式の非互換変更
- MINOR: スタイル・言語の追加
- PATCH: 抽出・整形の不具合修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
