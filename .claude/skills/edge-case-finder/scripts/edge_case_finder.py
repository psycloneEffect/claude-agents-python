#!/usr/bin/env python3
"""edge-case-finder 補助スクリプト: 型ヒントから境界値・異常値を列挙する。"""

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
    value: str  # Python 式として埋め込める文字列
    category: str  # 境界値 / 異常値 / 特殊値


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
            EdgeCase("ゼロ", "0", "境界値"),
            EdgeCase("1", "1", "境界値"),
            EdgeCase("負数", "-1", "境界値"),
            EdgeCase("32bit 上限", "2**31 - 1", "境界値"),
            EdgeCase("32bit 上限超過", "2**31", "境界値"),
            EdgeCase("64bit 下限", "-(2**63)", "境界値"),
        ]


class FloatProvider(EdgeCaseProvider):
    type_names = frozenset({"float", "decimal"})

    def cases(self) -> list[EdgeCase]:
        return [
            EdgeCase("ゼロ", "0.0", "境界値"),
            EdgeCase("負のゼロ", "-0.0", "特殊値"),
            EdgeCase("NaN", "float('nan')", "特殊値"),
            EdgeCase("無限大", "float('inf')", "特殊値"),
            EdgeCase("丸め誤差", "0.1 + 0.2", "特殊値"),
            EdgeCase("極小値", "5e-324", "境界値"),
        ]


class StrProvider(EdgeCaseProvider):
    type_names = frozenset({"str"})

    def cases(self) -> list[EdgeCase]:
        return [
            EdgeCase("空文字", "''", "境界値"),
            EdgeCase("空白のみ", "'   '", "異常値"),
            EdgeCase("マルチバイト", "'日本語'", "特殊値"),
            EdgeCase("絵文字(サロゲート)", "'👨‍👩‍👧'", "特殊値"),
            EdgeCase("超長文字列", "'a' * 10_000", "境界値"),
            EdgeCase("制御文字", "'a\\x00b'", "異常値"),
            EdgeCase("インジェクション文字列", '"\' OR 1=1 --"', "異常値"),
        ]


class BoolProvider(EdgeCaseProvider):
    type_names = frozenset({"bool"})

    def cases(self) -> list[EdgeCase]:
        return [EdgeCase("True", "True", "境界値"), EdgeCase("False", "False", "境界値")]


class CollectionProvider(EdgeCaseProvider):
    type_names = frozenset({"list", "tuple", "set", "dict", "sequence", "iterable", "mapping"})

    def cases(self) -> list[EdgeCase]:
        return [
            EdgeCase("空", "[]", "境界値"),
            EdgeCase("要素 1 件", "[x]", "境界値"),
            EdgeCase("重複要素", "[x, x]", "特殊値"),
            EdgeCase("大量要素", "[x] * 100_000", "境界値"),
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
        cases = provider.cases() if provider else [EdgeCase("型不明: 要手動検討", "...", "異常値")]
        if param.optional:
            cases = [EdgeCase("None", "None", "特殊値"), *cases]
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
    parser.add_argument("--pytest", action="store_true", help="parametrize 形式で出力")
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
                print(f"\n### 引数 `{param}`\n| 分類 | ケース | 値 |\n|---|---|---|")
                print("\n".join(f"| {c.category} | {c.label} | `{c.value}` |" for c in cases))
    return 0


if __name__ == "__main__":
    sys.exit(main())
