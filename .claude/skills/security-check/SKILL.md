---
name: security-check
description: OWASP Top 10 の観点でソースコードのセキュリティリスクを洗い出す。「脆弱性チェック」「セキュリティレビュー」「/security-check」で使用。
metadata:
  version: "1.0.0"
---

# security-check

## 概要
OWASP Top 10 のカテゴリに沿って、インジェクション・認証不備・設定ミスなどのリスクを洗い出す。パターンで拾える危険な書き方はスクリプトで検出し、認可設計やビジネスロジックの欠陥は Claude が文脈から判断する。

## 使うタイミング
- リリース前のセキュリティ確認、外部入力を扱うコードの変更時
- `/security-check [パス]`

## 手順
1. 下記スクリプトを `scripts/security_check.py` として実行する（Python / JS / TS / PHP / Ruby / Go を対象）。
2. 各所見について、実際に悪用可能か（入力が外部由来か、サニタイズ済みか）を Claude がデータフローを追って判定し、誤検知を除外する。
3. スクリプトで検出できない以下を Claude が確認する。
   - A01 アクセス制御: エンドポイントごとの認可チェック、IDOR
   - A04 安全でない設計: レート制限、権限昇格の経路
   - A09 ログ: 認証失敗の記録、ログへの機密情報出力
4. 「出力フォーマット」で報告する。攻撃シナリオと修正コードを必ず添える。

## 設計（OOP）
```mermaid
classDiagram
    class Rule {<<abstract>> +id +owasp +check(path, text) list~Finding~}
    Rule <|-- PatternRule
    RuleSet o-- Rule
    SecurityScanner --> RuleSet
    SecurityScanner --> Finding
    OwaspReporter --> Finding
```
- ルールは**データ駆動**（`PatternRule` のインスタンス定義）で、正規表現で表現できないものは `Rule` を継承して実装する。
- `RuleSet` が拡張子ごとの適用ルールを解決する（言語ごとの責務を Scanner から分離）。

## 実装（補助スクリプト: scripts/security_check.py）
```python
#!/usr/bin/env python3
"""security-check 補助スクリプト: OWASP Top 10 観点の危険パターンを検出する。"""

from __future__ import annotations

import argparse
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from pathlib import Path

__version__ = "1.0.0"
EXCLUDE_DIRS = {".git", ".venv", "venv", "node_modules", "vendor", "dist", "build"}
ALL = frozenset({".py", ".js", ".ts", ".tsx", ".jsx", ".php", ".rb", ".go"})


@dataclass(frozen=True)
class Finding:
    rule_id: str
    owasp: str
    severity: str
    path: Path
    line: int
    message: str


class Rule(ABC):
    rule_id: str
    owasp: str
    severity: str
    extensions: frozenset[str]

    def applies_to(self, path: Path) -> bool:
        return path.suffix in self.extensions

    @abstractmethod
    def check(self, path: Path, text: str) -> list[Finding]: ...


@dataclass
class PatternRule(Rule):
    rule_id: str
    owasp: str
    severity: str
    pattern: str
    message: str
    extensions: frozenset[str] = ALL
    _regex: re.Pattern[str] = field(init=False, repr=False)

    def __post_init__(self) -> None:
        self._regex = re.compile(self.pattern, re.IGNORECASE)

    def check(self, path: Path, text: str) -> list[Finding]:
        return [
            Finding(self.rule_id, self.owasp, self.severity, path, no, self.message)
            for no, line in enumerate(text.splitlines(), 1)
            if self._regex.search(line)
        ]


DEFAULT_RULES: list[Rule] = [
    PatternRule(
        "SC001",
        "A03 Injection",
        "High",
        r"""(execute|query|raw)\s*\(\s*(f["']|["'][^"']*["']\s*(\+|%)|`[^`]*\$\{)""",
        "SQL を文字列連結/補間で組み立てている。プレースホルダを使用",
    ),
    PatternRule(
        "SC002",
        "A03 Injection",
        "High",
        r"\b(eval|exec)\s*\(",
        "eval/exec の使用。外部入力が届く場合は任意コード実行",
    ),
    PatternRule(
        "SC003",
        "A03 Injection",
        "High",
        r"shell\s*=\s*True|child_process\.exec\(",
        "シェル経由のコマンド実行。引数リスト形式に変更",
    ),
    PatternRule(
        "SC004",
        "A02 Cryptographic Failures",
        "Medium",
        r"\b(md5|sha1)\s*\(|createHash\(['\"](md5|sha1)",
        "弱いハッシュ。パスワードには bcrypt/argon2、改ざん検知には SHA-256 以上",
    ),
    PatternRule(
        "SC005",
        "A07 Identification and Authentication Failures",
        "High",
        r"""(password|secret|api_?key|token)\s*[:=]\s*["'][^"']{6,}["']""",
        "認証情報のハードコード",
    ),
    PatternRule(
        "SC006",
        "A07 Identification and Authentication Failures",
        "Medium",
        r"verify\s*=\s*False|rejectUnauthorized\s*:\s*false|InsecureSkipVerify\s*:\s*true",
        "TLS 証明書検証の無効化",
    ),
    PatternRule(
        "SC007",
        "A08 Software and Data Integrity Failures",
        "High",
        r"pickle\.loads?\(|yaml\.load\((?!.*SafeLoader)|unserialize\(",
        "信頼できないデータのデシリアライズ",
    ),
    PatternRule(
        "SC008",
        "A05 Security Misconfiguration",
        "Medium",
        r"DEBUG\s*=\s*True|debug\s*=\s*True|Access-Control-Allow-Origin['\"]?\s*[,:]\s*['\"]\*",
        "デバッグ有効化またはワイルドカード CORS",
    ),
    PatternRule(
        "SC009",
        "A03 Injection (XSS)",
        "Medium",
        r"innerHTML\s*=|dangerouslySetInnerHTML|\|\s*safe\b",
        "エスケープ回避による XSS の可能性",
    ),
    PatternRule(
        "SC010",
        "A10 SSRF",
        "Medium",
        r"(requests\.(get|post)|fetch|axios\.(get|post))\(\s*(request|req)\.",
        "リクエスト由来の URL へサーバーからアクセスしている可能性",
    ),
]


class RuleSet:
    def __init__(self, rules: list[Rule]) -> None:
        self._rules = rules

    def for_file(self, path: Path) -> list[Rule]:
        return [r for r in self._rules if r.applies_to(path)]


class SecurityScanner:
    def __init__(self, rule_set: RuleSet) -> None:
        self.rule_set = rule_set

    def scan(self, root: Path) -> list[Finding]:
        files = (
            [root]
            if root.is_file()
            else [
                p
                for p in root.rglob("*")
                if p.is_file() and p.suffix in ALL and not EXCLUDE_DIRS & set(p.parts)
            ]
        )
        findings: list[Finding] = []
        for path in sorted(files):
            try:
                text = path.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                continue
            for rule in self.rule_set.for_file(path):
                findings.extend(rule.check(path, text))
        return findings


class OwaspReporter:
    _ORDER = {"High": 0, "Medium": 1, "Low": 2}

    def render(self, findings: list[Finding]) -> str:
        if not findings:
            return "パターン検出による所見はありません（設計上のリスクは別途確認が必要）。"
        rows = ["| 重大度 | OWASP | 場所 | ルール | 内容 |", "|---|---|---|---|---|"]
        for f in sorted(findings, key=lambda f: (self._ORDER[f.severity], str(f.path), f.line)):
            rows.append(
                f"| {f.severity} | {f.owasp} | {f.path}:{f.line} | {f.rule_id} | {f.message} |"
            )
        return "\n".join(rows)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, nargs="?", default=Path("."))
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    findings = SecurityScanner(RuleSet(DEFAULT_RULES)).scan(args.target)
    print(OwaspReporter().render(findings))
    return 1 if any(f.severity == "High" for f in findings) else 0


if __name__ == "__main__":
    sys.exit(main())
```

## 出力フォーマット
```markdown
## セキュリティチェック結果
| 重大度 | OWASP | 場所 | リスク | 攻撃シナリオ | 修正案 |
### スクリプト対象外で確認した項目
- A01 / A04 / A09 の確認結果
```

## 制約・注意
- OWASP カテゴリ ID は Top 10 2021 版に準拠。最新版で番号・名称が変わっている可能性があるため、運用前に公式の最新版と突き合わせること。
- 正規表現ベースのため誤検知が多い。悪用可能性の判定は必ず Claude が行う。
- 本スキルは診断補助であり、ペネトレーションテストの代替ではない。

## バージョン管理（SemVer）
- MAJOR: 出力フォーマット・終了コードの非互換変更、OWASP 版の切り替え
- MINOR: ルール追加
- PATCH: 正規表現の誤検知修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
