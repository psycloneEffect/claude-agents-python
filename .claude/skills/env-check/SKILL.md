---
name: env-check
description: 環境変数の設定漏れ、本番/開発の差分、コードで使っているのに未定義のキーを検出する。「環境変数チェック」「/env-check」で使用。
metadata:
  version: "1.0.0"
---

# env-check

## 概要
`.env.example`（定義の正）と各環境の `.env*` ファイル、およびソースコード中の参照（`os.environ` / `os.getenv` / `process.env` / `import.meta.env` 等）を突き合わせ、設定漏れ・未宣言の使用・本番に開発用の値が入っている疑いを検出する。**値そのものは出力しない。**

## 使うタイミング
- デプロイ前（`deploy-checklist` から参照）、環境変数を追加・削除した PR
- `/env-check [--env .env.production]`

## 手順
1. 下記スクリプトを `scripts/env_check.py` として実行する。
2. Claude が結果を分類する。
   - 未宣言の使用: `.env.example` へ追記を提案（説明コメント付き）
   - 定義のみで未使用: 削除候補（ただし外部ツールが読む変数の可能性を確認）
   - 本番の危険値: 該当キー名のみ報告し、値は表示しない
3. Secret Manager / CI 変数で管理している場合は、ユーザーにキー一覧（値なし）の提供を依頼して照合する。

## 設計（OOP）
```mermaid
classDiagram
    class EnvFile {+path +entries +keys() +parse(path)$}
    class CodeEnvScanner {+scan(root) dict}
    class EnvContext {+example +targets +usages}
    class EnvCheck {<<abstract>> +run(EnvContext) list~EnvIssue~}
    EnvCheck <|-- MissingInTargetCheck
    EnvCheck <|-- UndeclaredUsageCheck
    EnvCheck <|-- UnusedDeclarationCheck
    EnvCheck <|-- ProductionSafetyCheck
    EnvChecker o-- EnvCheck
    EnvChecker --> EnvContext
```
- 入力の収集（`EnvContext`）と判定（`EnvCheck`）を分離。各チェックは独立してテスト可能。
- `EnvIssue` は値を保持しない設計にして、レポート経由の秘密情報漏えいを構造的に防ぐ。

## 実装（補助スクリプト: scripts/env_check.py）
```python
#!/usr/bin/env python3
"""env-check 補助スクリプト: 環境変数の定義・使用・環境間差分を検査する（値は出力しない）。"""

from __future__ import annotations

import argparse
import re
import sys
from abc import ABC, abstractmethod
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path

__version__ = "1.0.0"
SOURCE_SUFFIXES = {".py", ".js", ".ts", ".tsx", ".jsx", ".mjs", ".cjs", ".rb", ".go", ".php"}
EXCLUDE_DIRS = {".git", "node_modules", ".venv", "venv", "dist", "build"}


@dataclass(frozen=True)
class EnvFile:
    path: Path
    entries: dict[str, str]

    _LINE = re.compile(r"^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$")

    @classmethod
    def parse(cls, path: Path) -> EnvFile:
        entries = {}
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.lstrip().startswith("#"):
                continue
            m = cls._LINE.match(line)
            if m:
                entries[m.group(1)] = m.group(2).split(" #")[0].strip().strip("'\"")
        return cls(path, entries)

    def keys(self) -> set[str]:
        return set(self.entries)


class CodeEnvScanner:
    _PATTERNS = [
        re.compile(r"os\.environ(?:\.get)?\s*[\[(]\s*[\"']([A-Z0-9_]+)"),
        re.compile(r"os\.getenv\(\s*[\"']([A-Z0-9_]+)"),
        re.compile(r"process\.env\.([A-Z0-9_]+)"),
        re.compile(r"process\.env\[\s*[\"']([A-Z0-9_]+)"),
        re.compile(r"import\.meta\.env\.([A-Z0-9_]+)"),
        re.compile(r"ENV\.fetch\(\s*[\"']([A-Z0-9_]+)|ENV\[\s*[\"']([A-Z0-9_]+)"),
        re.compile(r"os\.Getenv\(\s*\"([A-Z0-9_]+)"),
        re.compile(r"(?<![.\w])getenv\(\s*[\"']([A-Z0-9_]+)"),
    ]

    def scan(self, root: Path) -> dict[str, list[str]]:
        usages: dict[str, list[str]] = defaultdict(list)
        for path in root.rglob("*"):
            if (
                path.suffix not in SOURCE_SUFFIXES
                or EXCLUDE_DIRS & set(path.parts)
                or not path.is_file()
            ):
                continue
            try:
                lines = path.read_text(encoding="utf-8").splitlines()
            except UnicodeDecodeError:
                continue
            for no, line in enumerate(lines, 1):
                for regex in self._PATTERNS:
                    for m in regex.finditer(line):
                        key = next(g for g in m.groups() if g)
                        usages[key].append(f"{path}:{no}")
        return dict(usages)


@dataclass
class EnvContext:
    example: EnvFile
    targets: list[EnvFile]
    usages: dict[str, list[str]] = field(default_factory=dict)


@dataclass(frozen=True)
class EnvIssue:
    check: str
    key: str
    where: str  # 値は意図的に持たない


class EnvCheck(ABC):
    name: str

    @abstractmethod
    def run(self, ctx: EnvContext) -> list[EnvIssue]: ...


class MissingInTargetCheck(EnvCheck):
    name = "定義漏れ（example にあり環境にない）"

    def run(self, ctx: EnvContext) -> list[EnvIssue]:
        return [
            EnvIssue(self.name, k, t.path.name)
            for t in ctx.targets
            for k in sorted(ctx.example.keys() - t.keys())
        ]


class UndeclaredUsageCheck(EnvCheck):
    name = "未宣言の使用（コードで参照、example にない）"
    IGNORED = {"NODE_ENV", "PATH", "HOME", "PORT", "CI", "TZ", "LANG", "PWD", "USER"}

    def run(self, ctx: EnvContext) -> list[EnvIssue]:
        return [
            EnvIssue(self.name, k, ", ".join(locs[:3]))
            for k, locs in sorted(ctx.usages.items())
            if k not in ctx.example.keys() | self.IGNORED
        ]


class UnusedDeclarationCheck(EnvCheck):
    name = "未使用の可能性（example にあり参照なし）"

    def run(self, ctx: EnvContext) -> list[EnvIssue]:
        return [
            EnvIssue(self.name, k, ctx.example.path.name)
            for k in sorted(ctx.example.keys() - set(ctx.usages))
        ]


class ProductionSafetyCheck(EnvCheck):
    """本番ファイルで、空値・ローカル向け値・プレースホルダ値・デバッグ有効化を検出する。"""

    name = "本番の危険値の疑い"
    _UNSAFE_VALUE = re.compile(
        r"localhost|127\.0\.0\.1|changeme|example|dummy|^xxx+$|^todo$", re.IGNORECASE
    )
    _DEBUG_KEY = re.compile(r"DEBUG|VERBOSE", re.IGNORECASE)
    _TRUTHY = re.compile(r"^(true|1|yes|on)$", re.IGNORECASE)

    def _unsafe(self, key: str, value: str) -> bool:
        if value == "" or self._UNSAFE_VALUE.search(value):
            return True
        return bool(self._DEBUG_KEY.search(key) and self._TRUTHY.match(value))

    def run(self, ctx: EnvContext) -> list[EnvIssue]:
        return [
            EnvIssue(self.name, k, t.path.name)
            for t in ctx.targets
            if "prod" in t.path.name.lower()
            for k, v in t.entries.items()
            if self._unsafe(k, v)
        ]


class EnvChecker:
    def __init__(self, checks: list[EnvCheck]) -> None:
        self.checks = checks

    def run(self, ctx: EnvContext) -> list[EnvIssue]:
        return [i for c in self.checks for i in c.run(ctx)]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."))
    parser.add_argument("--example", default=".env.example")
    parser.add_argument(
        "--env", action="append", default=[], help="比較対象（複数可）。省略時は .env* を自動検出"
    )
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    example_path = args.repo / args.example
    if not example_path.exists():
        print(
            f"{example_path} がありません。まず定義ファイルの作成を提案してください。",
            file=sys.stderr,
        )
        return 2
    target_paths = [args.repo / e for e in args.env] or [
        p
        for p in sorted(args.repo.glob(".env*"))
        if p.name != args.example and not p.name.endswith((".example", ".sample"))
    ]
    ctx = EnvContext(
        EnvFile.parse(example_path),
        [EnvFile.parse(p) for p in target_paths if p.exists()],
        CodeEnvScanner().scan(args.repo),
    )
    issues = EnvChecker(
        [
            MissingInTargetCheck(),
            UndeclaredUsageCheck(),
            UnusedDeclarationCheck(),
            ProductionSafetyCheck(),
        ]
    ).run(ctx)
    print(
        f"比較対象: {', '.join(t.path.name for t in ctx.targets) or 'なし（コードとの照合のみ）'}\n"
    )
    print("| 検査 | キー | 場所 |\n|---|---|---|")
    for i in issues:
        print(f"| {i.check} | `{i.key}` | {i.where} |")
    return 1 if any(i.check != UnusedDeclarationCheck.name for i in issues) else 0


if __name__ == "__main__":
    sys.exit(main())
```

## 出力フォーマット
```markdown
## 環境変数チェック
| 検査 | キー | 場所 | 対応案 |
（値は一切記載しない）
```

## 制約・注意
- `.env` 実ファイルには秘密情報が含まれる。読み取りはキー判定のためだけに行い、値を会話・レポートに出さない。
- 動的なキー参照（`process.env[name]`）は検出できない。
- 危険値の判定はヒューリスティック（空値・`localhost`・`changeme`・DEBUG 系キーの有効化など）。

## バージョン管理（SemVer）
- MAJOR: 出力形式・終了コードの非互換変更
- MINOR: 言語パターン・チェックの追加
- PATCH: 判定ロジックの修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
