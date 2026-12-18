---
name: naming-review
description: 命名規則（camelCase / snake_case / PascalCase / UPPER_SNAKE）の統一をチェックする。「命名チェック」「/naming-review」で使用。
metadata:
  version: "1.0.0"
---

# naming-review

## 概要
言語ごとの命名規則に対して、関数・変数・クラス・定数の名前が規約に沿っているかを検査する。規約違反の機械判定はスクリプト、名前の「意味の妥当性」（`data`, `tmp`, `flag` のような曖昧名）は Claude が判断する。

## 使うタイミング
- 命名の揺れが気になるとき、新メンバーのコードレビュー
- `/naming-review [パス]`

## 手順
1. プロジェクト固有の規約（`naming.md` や Lint 設定）があれば読み、ポリシーを上書きする。
2. 下記スクリプトを `scripts/naming_review.py` として実行する（Python / JS / TS）。
3. Claude が追加で確認する: 曖昧名、略語の揺れ（`usr`/`user`）、真偽値の接頭辞（`is`/`has`）、単数・複数の不一致。
4. リネーム案は影響範囲（参照箇所数）とともに提示する。公開 API のリネームは破壊的変更である旨を明記。

## 設計（OOP）
```mermaid
classDiagram
    class NamingConvention {<<abstract>> +matches(name) bool +convert(name) str}
    NamingConvention <|-- SnakeCase
    NamingConvention <|-- CamelCase
    NamingConvention <|-- PascalCase
    NamingConvention <|-- UpperSnakeCase
    class SymbolExtractor {<<abstract>> +extract(text) list~Symbol~}
    SymbolExtractor <|-- PythonExtractor
    SymbolExtractor <|-- ScriptExtractor
    NamingPolicy --> NamingConvention
    NamingChecker --> NamingPolicy
    NamingChecker --> SymbolExtractor
```
- **Strategy**: 規約（`NamingConvention`）と抽出方法（`SymbolExtractor`）を独立に差し替え可能。
- `NamingPolicy` が「シンボル種別 → 規約」の対応を保持し、言語やチーム規約の違いを吸収する。
- 規約クラスは `convert()` で修正案も生成する。

## 実装（補助スクリプト: scripts/naming_review.py）
```python
#!/usr/bin/env python3
"""naming-review 補助スクリプト: 命名規則違反を検出し修正案を出す。"""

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
    FUNCTION = "関数"
    VARIABLE = "変数"
    CLASS = "クラス"
    CONSTANT = "定数"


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
        for node in tree.body:  # モジュール直下の全大文字は定数とみなす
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
        print("命名規則違反は検出されませんでした。")
        return 0
    print("| 場所 | 種別 | 名前 | 期待規約 | 修正案 |\n|---|---|---|---|---|")
    for v in violations:
        print(
            f"| {v.path}:{v.symbol.line} | {v.symbol.kind.value} | `{v.symbol.name}` | {v.expected} | `{v.suggestion}` |"
        )
    return 1


if __name__ == "__main__":
    sys.exit(main())
```

## 出力フォーマット
```markdown
## 命名レビュー
### 規約違反
| 場所 | 種別 | 名前 | 期待規約 | 修正案 | 参照箇所数 |
### 意味的な改善提案
| 名前 | 問題 | 提案 |
```

## 制約・注意
- JS/TS は正規表現抽出のため、分割代入・デコレータ・型エイリアスなどは対象外。厳密さが必要なら ESLint の `@typescript-eslint/naming-convention` を併用する。
- 外部ライブラリ由来の名前（API レスポンスのキー等）は違反扱いしない。

## バージョン管理（SemVer）
- MAJOR: デフォルト規約の変更、出力フォーマットの非互換変更
- MINOR: 対応言語・シンボル種別の追加
- PATCH: 抽出・判定の誤り修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
