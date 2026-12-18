---
name: refactor
description: 重複排除・関数分割・責務整理などのリファクタリングを提案する。「リファクタして」「整理して」「/refactor」で使用。
metadata:
  version: "1.0.0"
---

# refactor

## 概要
コードの臭い（重複コード、長い関数、長い引数リスト、巨大クラス）を検出し、Martin Fowler のリファクタリングカタログに対応する手法で改善案を提示する。外部から見た振る舞いを変えないことを最優先とし、テストで担保できない変更は提案に留める。

## 使うタイミング
- 機能追加前の下準備、レビューで「読みにくい」と指摘されたとき
- `/refactor <パス>`

## 手順
1. 対象にテストがあるか確認する。ない場合は先に `test-gen` で特性テスト（現状の振る舞いを固定するテスト）を作るよう提案する。
2. 下記スクリプトを `scripts/refactor_scan.py` として実行し、臭いを検出する。
3. Claude が優先度を付ける（変更頻度が高い・バグが多い箇所を優先）。
4. 1 つの提案 = 1 つの手法 = 1 コミットの粒度で、Before/After のコードを示す。
5. ユーザーの承認後に適用し、テストを実行する。複数の手法を一度に適用しない。

## 設計（OOP）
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
- 検出（`SmellDetector`）と処方（`RefactoringCatalog`）を分離。カタログはデータとして保持し、チーム独自の手法を追加しやすくする。
- 重複検出は識別子を正規化した AST のハッシュで比較する（変数名だけ違うコピペも検出）。

## 実装（補助スクリプト: scripts/refactor_scan.py）
```python
#!/usr/bin/env python3
"""refactor 補助スクリプト: コードの臭いを検出しリファクタリング手法を提案する。"""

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
    DUPLICATE = "重複コード"
    LONG_FUNCTION = "長い関数"
    LONG_PARAMS = "長い引数リスト"
    LARGE_CLASS = "巨大なクラス"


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
    """識別子・定数を正規化し、構造だけを比較できるようにする。"""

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
            Smell(SmellKind.DUPLICATE, locs[0], "構造が同一: " + ", ".join(locs[1:]))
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
                            SmellKind.LONG_FUNCTION, f"{mod.path}:{fn.lineno} {fn.name}", f"{n} 行"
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
                            f"{len(names)} 個: {', '.join(names)}",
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
                            f"メソッド {len(methods)} / 属性 {len(attrs)}",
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
        print("検出された臭いはありません。")
        return 0
    print("| 臭い | 場所 | 詳細 | 候補手法 |\n|---|---|---|---|")
    for smell, techniques in results:
        print(
            f"| {smell.kind.value} | {smell.location} | {smell.detail} | {' / '.join(techniques)} |"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## 出力フォーマット
```markdown
## リファクタリング提案
### 1. <手法名>: <対象>
- 臭い / 理由
- Before / After（コード）
- 振る舞いを担保するテスト
- リスク
```

## 制約・注意
- 閾値（40 行・5 引数など）は目安。チーム規約があれば上書きする。
- 公開 API のシグネチャ変更は破壊的変更。呼び出し側への影響を必ず併記する。
- Python 3.10 以上が必要（`X | Y` 型エイリアスと `usedforsecurity` 引数を使用）。

## バージョン管理（SemVer）
- MAJOR: 出力形式・閾値デフォルトの非互換変更
- MINOR: Detector・カタログ項目の追加
- PATCH: 検出ロジックの修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
