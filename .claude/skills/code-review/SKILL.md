---
name: code-review
description: 可読性・セキュリティ・パフォーマンスの3観点でコードレビューを統一的に行う。「レビューして」「/code-review」で使用。
metadata:
  version: "1.1.0"
---

# code-review

## 概要
レビュー観点（可読性・セキュリティ・パフォーマンス）を統一し、誰がレビューしても同じ粒度の指摘が出るようにする。機械的に判定できる部分は補助スクリプトで検出し、設計判断や文脈依存の指摘は Claude が行う。

## 使うタイミング
- PR・差分・指定ファイルのレビュー依頼
- `/code-review [パス]`

## 手順
1. 同じフォルダの `checklist.md` を読む。「§4 チーム固有の規約」と「§5 よくある指摘パターン」を最優先の観点とする。
2. 対象を確定する（引数のパス、なければ `git diff --name-only` の変更ファイル）。
3. Python ファイルが含まれる場合、下記スクリプトを `scripts/review.py` として実行し機械的な所見を得る。
4. スクリプトの所見を起点に、Claude が `checklist.md` の §1〜§3 に沿って以下を確認する。
   - 可読性: 責務の分離、命名の意図、コメントと実装の乖離
   - セキュリティ: 入力検証、認可漏れ、秘密情報の扱い
   - パフォーマンス: 計算量、I/O の回数、不要なアロケーション
5. 「出力フォーマット」に従い、重大度順に報告する。指摘には必ず根拠（行番号）と修正案を付け、該当する checklist の項目番号（例: `T-01`, `P-02`）があれば併記する。重大度は checklist.md の定義に従う。
6. 同じ指摘を 2 回以上した場合は、`checklist.md` の §4 か §5 への追記をユーザーに提案する（スキルを育てる）。

## サポートファイル
- `checklist.md`: チーム規約・よくある指摘パターン・重大度の定義（`dev-skills` 配下の全スキル共通）

## 設計（OOP）
```mermaid
classDiagram
    class Rule {<<abstract>> +check(SourceFile) list~Finding~}
    Rule <|-- LongFunctionRule
    Rule <|-- DeepNestingRule
    Rule <|-- HardcodedSecretRule
    Rule <|-- NestedLoopRule
    CodeReviewer o-- Rule
    CodeReviewer --> SourceFile
    CodeReviewer --> Finding
    MarkdownReporter --> Finding
```
- **Strategy パターン**: 観点ごとのルールを `Rule` のサブクラスとして差し替え可能にする。
- **開放閉鎖原則**: 新ルール追加は `Rule` を継承して `CodeReviewer` に渡すだけで、既存コードを変更しない。
- `Finding` / `SourceFile` は不変（frozen dataclass）。

## 実装（補助スクリプト: scripts/review.py）
```python
#!/usr/bin/env python3
"""code-review 補助スクリプト: Python ソースを静的解析し所見を Markdown で出力する。"""

from __future__ import annotations

import argparse
import ast
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from enum import Enum
from pathlib import Path

__version__ = "1.1.0"
EXCLUDE_DIRS = {".git", ".venv", "venv", "node_modules", "__pycache__", "build", "dist"}


class Severity(Enum):
    HIGH = "High"
    MEDIUM = "Medium"
    LOW = "Low"


class Category(Enum):
    READABILITY = "可読性"
    SECURITY = "セキュリティ"
    PERFORMANCE = "パフォーマンス"


@dataclass(frozen=True)
class Finding:
    rule_id: str
    category: Category
    severity: Severity
    path: Path
    line: int
    message: str


@dataclass(frozen=True)
class SourceFile:
    path: Path
    text: str
    tree: ast.AST

    @classmethod
    def load(cls, path: Path) -> SourceFile:
        text = path.read_text(encoding="utf-8")
        return cls(path, text, ast.parse(text, filename=str(path)))


class Rule(ABC):
    rule_id: str
    category: Category
    severity: Severity

    @abstractmethod
    def check(self, src: SourceFile) -> list[Finding]: ...

    def _finding(self, src: SourceFile, line: int, message: str) -> Finding:
        return Finding(self.rule_id, self.category, self.severity, src.path, line, message)


class LongFunctionRule(Rule):
    rule_id, category, severity = "CR001", Category.READABILITY, Severity.MEDIUM

    def __init__(self, max_lines: int = 50) -> None:
        self.max_lines = max_lines

    def check(self, src: SourceFile) -> list[Finding]:
        out = []
        for node in ast.walk(src.tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                length = (node.end_lineno or node.lineno) - node.lineno + 1
                if length > self.max_lines:
                    out.append(
                        self._finding(
                            src,
                            node.lineno,
                            f"関数 `{node.name}` が {length} 行（上限 {self.max_lines}）。分割を検討",
                        )
                    )
        return out


class DeepNestingRule(Rule):
    rule_id, category, severity = "CR002", Category.READABILITY, Severity.LOW
    _BLOCKS = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.With, ast.AsyncWith, ast.Try)
    _SCOPES = (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)

    def __init__(self, max_depth: int = 4) -> None:
        self.max_depth = max_depth

    def check(self, src: SourceFile) -> list[Finding]:
        out: list[Finding] = []
        self._visit(src, src.tree, 0, out)
        return out

    def _visit(self, src: SourceFile, node: ast.AST, depth: int, out: list[Finding]) -> None:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, self._SCOPES):
                self._visit(src, child, 0, out)
                continue
            d = depth + 1 if isinstance(child, self._BLOCKS) else depth
            if d > self.max_depth:
                out.append(
                    self._finding(
                        src,
                        child.lineno,
                        f"ネストが {d} 段（上限 {self.max_depth}）。早期 return を検討",
                    )
                )
                continue
            self._visit(src, child, d, out)


class HardcodedSecretRule(Rule):
    rule_id, category, severity = "CR003", Category.SECURITY, Severity.HIGH
    _PATTERN = re.compile(
        r"""(password|passwd|secret|api_?key|token)\s*=\s*["'][^"']{6,}["']""", re.IGNORECASE
    )

    def check(self, src: SourceFile) -> list[Finding]:
        return [
            self._finding(src, no, "秘密情報のハードコードの疑い。環境変数か Secret Manager へ")
            for no, line in enumerate(src.text.splitlines(), 1)
            if self._PATTERN.search(line)
        ]


class NestedLoopRule(Rule):
    rule_id, category, severity = "CR004", Category.PERFORMANCE, Severity.LOW
    _LOOPS = (ast.For, ast.AsyncFor, ast.While)

    def check(self, src: SourceFile) -> list[Finding]:
        out = []
        for outer in ast.walk(src.tree):
            if isinstance(outer, self._LOOPS):
                for inner in ast.walk(outer):
                    if inner is not outer and isinstance(inner, self._LOOPS):
                        out.append(
                            self._finding(
                                src, inner.lineno, "多重ループ。dict/set による O(n) 化を検討"
                            )
                        )
                        break
        return out


class CodeReviewer:
    def __init__(self, rules: list[Rule]) -> None:
        self.rules = rules

    def review(self, paths: list[Path]) -> list[Finding]:
        findings: list[Finding] = []
        for path in paths:
            try:
                src = SourceFile.load(path)
            except (SyntaxError, UnicodeDecodeError) as exc:
                print(f"skip {path}: {exc}", file=sys.stderr)
                continue
            for rule in self.rules:
                findings.extend(rule.check(src))
        order = list(Severity)
        return sorted(findings, key=lambda f: (order.index(f.severity), str(f.path), f.line))


class MarkdownReporter:
    def render(self, findings: list[Finding]) -> str:
        if not findings:
            return "機械的に検出された所見はありません。"
        rows = ["| 重大度 | 観点 | 場所 | ルール | 内容 |", "|---|---|---|---|---|"]
        rows += [
            f"| {f.severity.value} | {f.category.value} | {f.path}:{f.line} | {f.rule_id} | {f.message} |"
            for f in findings
        ]
        return "\n".join(rows)


def collect(target: Path) -> list[Path]:
    if target.is_file():
        return [target]
    return sorted(p for p in target.rglob("*.py") if not EXCLUDE_DIRS & set(p.parts))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, nargs="?", default=Path("."))
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    reviewer = CodeReviewer(
        [LongFunctionRule(), DeepNestingRule(), HardcodedSecretRule(), NestedLoopRule()]
    )
    findings = reviewer.review(collect(args.target))
    print(MarkdownReporter().render(findings))
    return 1 if any(f.severity is Severity.HIGH for f in findings) else 0


if __name__ == "__main__":
    sys.exit(main())
```

## 出力フォーマット
```markdown
## レビュー結果: <対象>
### サマリー
High: n / Medium: n / Low: n
### 指摘
| 重大度 | 観点 | 場所 | 内容 | 修正案 | checklist |
### 良い点
- （1〜3点）
```

## 制約・注意
- スクリプトは Python 専用のヒューリスティック。他言語は Claude が同じ観点で目視レビューする。
- 検出は誤検知・見逃しを含む。スクリプト結果をそのまま結論にしない。
- 終了コード: High があれば 1（CI での利用を想定）。

## バージョン管理（SemVer）
- MAJOR: 出力フォーマット・CLI 引数・終了コードの非互換変更
- MINOR: ルール追加など後方互換な機能追加
- PATCH: 誤検知修正・文言修正

| Version | Date | 内容 |
|---|---|---|
| 1.2.0 | 2026-10-13 | `checklist.md` §5 に P-03・P-04 を追加（スクリプトは変更なし） |
| 1.1.0 | 2026-10-13 | サポートファイル `checklist.md` を追加し、手順で参照・項目番号を併記するよう変更 |
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
