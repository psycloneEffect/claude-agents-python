---
name: type-strengthen
description: TypeScript の型を強化する（any 排除・型ガード追加・strict 設定の確認）。「型を厳しくして」「any を消して」「/type-strengthen」で使用。
metadata:
  version: "1.0.0"
---

# type-strengthen

## 概要
TypeScript コード中の `any`、`as any`、`@ts-ignore`、非 null アサーション（`!`）、戻り値型のない export 関数を検出し、`tsconfig.json` の strict 系オプションを監査する。置き換え先の型（`unknown` + 型ガード、ジェネリクス、判別可能なユニオン）は Claude が実装と利用箇所から設計する。

## 使うタイミング
- 型安全性の底上げ、`strict` 有効化の準備、ランタイムエラーの予防
- `/type-strengthen [パス]`

## 手順
1. 下記スクリプトを `scripts/type_strengthen.py` として実行し、弱い型の箇所と tsconfig の監査結果を得る。
2. Claude が各箇所の置き換え方針を決める。
   - 外部入力（API レスポンス・JSON.parse）: `unknown` + 型ガード、またはスキーマ検証（Zod 等）
   - 汎用関数: ジェネリクス
   - 状態の分岐: 判別可能なユニオン + 網羅性チェック（`never`）
3. 変更後に `tsc --noEmit` を実行し、新たな型エラーがないことを確認する（ユーザー環境で実行できない場合は依頼する）。
4. strict 未有効のプロジェクトでは、一括有効化ではなくオプション単位の段階導入計画を提案する。

## 設計（OOP）
```mermaid
classDiagram
    class TsSource {+path +lines +code_lines()}
    class TypeRule {<<abstract>> +id +check(TsSource) list~Weakness~}
    TypeRule <|-- ExplicitAnyRule
    TypeRule <|-- AnyAssertionRule
    TypeRule <|-- TsIgnoreRule
    TypeRule <|-- NonNullAssertionRule
    TypeRule <|-- MissingReturnTypeRule
    class TsConfigAuditor {+audit(path) list~str~}
    TypeStrengthenAnalyzer o-- TypeRule
    TypeStrengthenAnalyzer --> TsConfigAuditor
```
- `TsSource.code_lines()` がコメント・文字列リテラルを除去した行を提供し、各ルールの誤検知を共通処理で抑える。
- tsconfig の監査は独立クラスに分離（ソース解析とは変更理由が異なるため）。

## 実装（補助スクリプト: scripts/type_strengthen.py）
```python
#!/usr/bin/env python3
"""type-strengthen 補助スクリプト: TypeScript の弱い型と tsconfig の strict 設定を監査する。"""

from __future__ import annotations

import argparse
import json
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path

__version__ = "1.0.0"


@dataclass(frozen=True)
class Weakness:
    rule_id: str
    path: Path
    line: int
    snippet: str
    advice: str


class TsSource:
    _STRING = re.compile(r"(['\"`])(?:\\.|(?!\1).)*\1")

    def __init__(self, path: Path) -> None:
        self.path = path
        self.lines = path.read_text(encoding="utf-8").splitlines()

    def code_lines(self) -> list[tuple[int, str, str]]:
        """(行番号, 文字列とコメントを除去した行, 元の行) を返す。ブロックコメントも除去。"""
        out, in_block = [], False
        for no, raw in enumerate(self.lines, 1):
            line = raw
            if in_block:
                end = line.find("*/")
                if end < 0:
                    continue
                line, in_block = line[end + 2 :], False
            line = re.sub(r"/\*.*?\*/", "", line)
            if "/*" in line:
                line, in_block = line[: line.find("/*")], True
            line = self._STRING.sub('""', line)
            out.append((no, line, raw))
        return out


class TypeRule(ABC):
    rule_id: str
    advice: str

    @abstractmethod
    def check(self, src: TsSource) -> list[Weakness]: ...

    def _w(self, src: TsSource, no: int, raw: str) -> Weakness:
        return Weakness(self.rule_id, src.path, no, raw.strip()[:80], self.advice)


class RegexTypeRule(TypeRule):
    pattern: re.Pattern[str]
    use_comments: bool = False  # True ならコメントを残した元の行で判定

    def check(self, src: TsSource) -> list[Weakness]:
        if self.use_comments:
            return [
                self._w(src, no, raw)
                for no, raw in enumerate(src.lines, 1)
                if self.pattern.search(raw)
            ]
        return [
            self._w(src, no, raw)
            for no, code, raw in src.code_lines()
            if self.pattern.search(code.split("//")[0])
        ]


class ExplicitAnyRule(RegexTypeRule):
    rule_id, pattern = (
        "TS001",
        re.compile(r"(:\s*any\b|<any>|\bany\[\]|Array<any>|Record<[^,>]+,\s*any>)"),
    )
    advice = "unknown + 型ガード、またはジェネリクスへ"


class AnyAssertionRule(RegexTypeRule):
    rule_id, pattern = "TS002", re.compile(r"\bas\s+any\b|\bas\s+unknown\s+as\b")
    advice = "型アサーションで検査を回避している。型ガード関数（x is T）を実装"


class TsIgnoreRule(RegexTypeRule):
    rule_id, pattern, use_comments = "TS003", re.compile(r"@ts-(ignore|nocheck)"), True
    advice = "@ts-expect-error + 理由コメントに変更し、根本の型を修正"


class NonNullAssertionRule(RegexTypeRule):
    rule_id, pattern = "TS004", re.compile(r"[\w)\]]!(?=[.\[(;,)\s])(?!=)")
    advice = "非 null アサーション。早期 return やオプショナルチェーンで絞り込み"


class MissingReturnTypeRule(RegexTypeRule):
    rule_id = "TS005"
    pattern = re.compile(
        r"^\s*export\s+(?:default\s+)?(?:async\s+)?function\s+\w*\s*(?:<[^>]*>)?\([^)]*\)\s*\{"
    )
    advice = "export 関数に戻り値型を明示（公開 I/F の意図しない変化を防ぐ）"


class TsConfigAuditor:
    REQUIRED = {
        "strict": True,
        "noUncheckedIndexedAccess": True,
        "noImplicitOverride": True,
        "exactOptionalPropertyTypes": True,
        "noFallthroughCasesInSwitch": True,
    }

    def audit(self, path: Path) -> list[str]:
        if not path.exists():
            return [f"{path} が見つかりません"]
        text = re.sub(r"(?<![:\"])//.*$", "", path.read_text(encoding="utf-8"), flags=re.MULTILINE)
        text = re.sub(r"/\*.*?\*/", "", text, flags=re.DOTALL)
        text = re.sub(r",(\s*[}\]])", r"\1", text)  # 末尾カンマ
        try:
            options = json.loads(text).get("compilerOptions", {})
        except json.JSONDecodeError as exc:
            return [f"tsconfig を解析できません（extends 先も含め手動確認）: {exc}"]
        return [
            f"`{k}` が未設定または false（推奨: true）"
            for k, v in self.REQUIRED.items()
            if options.get(k) is not v
        ]


class TypeStrengthenAnalyzer:
    def __init__(self, rules: list[TypeRule]) -> None:
        self.rules = rules

    def analyze(self, root: Path) -> list[Weakness]:
        files = (
            [root]
            if root.is_file()
            else sorted(
                p
                for p in root.rglob("*")
                if p.suffix in (".ts", ".tsx")
                and not p.name.endswith(".d.ts")
                and not {"node_modules", "dist", "build", ".git"} & set(p.parts)
            )
        )
        out: list[Weakness] = []
        for f in files:
            src = TsSource(f)
            for rule in self.rules:
                out.extend(rule.check(src))
        return sorted(out, key=lambda w: (str(w.path), w.line))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, nargs="?", default=Path("."))
    parser.add_argument("--tsconfig", type=Path, default=Path("tsconfig.json"))
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    rules = [
        ExplicitAnyRule(),
        AnyAssertionRule(),
        TsIgnoreRule(),
        NonNullAssertionRule(),
        MissingReturnTypeRule(),
    ]
    weaknesses = TypeStrengthenAnalyzer(rules).analyze(args.target)
    print("## tsconfig 監査")
    print("\n".join(f"- {m}" for m in TsConfigAuditor().audit(args.tsconfig)) or "- 問題なし")
    print("\n## 弱い型\n| 場所 | ルール | コード | 方針 |\n|---|---|---|---|")
    for w in weaknesses:
        snippet = w.snippet.replace("|", r"\|")
        print(f"| {w.path}:{w.line} | {w.rule_id} | `{snippet}` | {w.advice} |")
    print(f"\n合計 {len(weaknesses)} 件", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## 出力フォーマット
```markdown
## 型強化レポート
### tsconfig 監査
### 弱い型（件数: ルール別）
### 修正案
| 場所 | Before | After | 影響範囲 |
### strict 段階導入計画（未有効の場合）
```

## 制約・注意
- 正規表現ベースのため、ジェネリクスや複雑な構文で誤検知がありうる。正確な網羅には `@typescript-eslint/no-explicit-any` 等の Lint ルールを併用。
- `tsconfig` の `extends` 先は解析しない。
- `exactOptionalPropertyTypes` は既存コードへの影響が大きい。導入は最後に回すことを推奨。

## バージョン管理（SemVer）
- MAJOR: 推奨 tsconfig 設定の変更、出力形式の非互換変更
- MINOR: ルール追加
- PATCH: 誤検知修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
