---
name: sql-optimize
description: スロークエリの改善提案とインデックス設計レビューを行う。「SQL を速くして」「インデックス見て」「/sql-optimize」で使用。
metadata:
  version: "1.0.0"
---

# sql-optimize

## 概要
SQL ファイルやスロークエリログから、インデックスが効かない書き方（前方ワイルドカード LIKE、列への関数適用、暗黙の型変換を招く比較など）を検出し、WHERE / JOIN / ORDER BY の列からインデックス候補を提案する。最終判断は実行計画（`EXPLAIN` / `EXPLAIN ANALYZE`）で行う。

## 使うタイミング
- スロークエリの改善、新規テーブル・クエリのインデックス設計レビュー
- `/sql-optimize <.sql ファイル or ログ> [--dialect postgres|mysql]`

## 手順
1. 対象クエリと、可能なら以下をユーザーから取得する: DDL（既存インデックス）、テーブル行数、`EXPLAIN ANALYZE` の結果。
2. 下記スクリプトを `scripts/sql_optimize.py` として実行し、アンチパターンとインデックス候補を得る。
3. Claude が実行計画を読み、ボトルネック（Seq Scan / filesort / 推定行数のずれ）を特定する。
4. 改善案ごとに「書き換え後 SQL」「追加/変更インデックスの DDL」「書き込み性能・容量へのトレードオフ」を示す。
5. 本番 DB でのインデックス作成は、ロックの影響（PostgreSQL は `CREATE INDEX CONCURRENTLY`、MySQL は Online DDL 可否）を明記し、実行はユーザーに委ねる。

## 設計（OOP）
```mermaid
classDiagram
    class SqlStatement {+text +normalized +where_clause() +join_columns() +order_columns()}
    class SqlSplitter {+split(text) list~SqlStatement~}
    class AntiPatternRule {<<abstract>> +check(SqlStatement) Advice}
    AntiPatternRule <|-- SelectStarRule
    AntiPatternRule <|-- LeadingWildcardRule
    AntiPatternRule <|-- FunctionOnColumnRule
    AntiPatternRule <|-- NotInSubqueryRule
    AntiPatternRule <|-- LargeOffsetRule
    AntiPatternRule <|-- OrConditionRule
    class IndexAdvisor {+suggest(SqlStatement) IndexCandidate}
    SqlOptimizer --> SqlSplitter
    SqlOptimizer o-- AntiPatternRule
    SqlOptimizer --> IndexAdvisor
```
- インデックス候補は「等価条件列 → 範囲条件列 → ORDER BY 列」の順で複合インデックスを組む一般則に従う。
- 本格的な SQL パーサは使わない軽量実装。複雑な CTE・サブクエリは Claude が補う。

## 実装（補助スクリプト: scripts/sql_optimize.py）
```python
#!/usr/bin/env python3
"""sql-optimize 補助スクリプト: SQL アンチパターンの検出とインデックス候補の提案。"""

from __future__ import annotations

import argparse
import re
import sys
from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path

__version__ = "1.0.0"
CLAUSE_END = r"(?=\bGROUP\s+BY\b|\bORDER\s+BY\b|\bLIMIT\b|\bHAVING\b|\bUNION\b|\bOFFSET\b|$)"
COL = r"(?:\w+\.)?(\w+)"
SQL_KEYWORDS = {"NOT", "AND", "OR", "WHERE", "IS", "NULL", "EXISTS", "SELECT", "BETWEEN", "LIKE"}


@dataclass(frozen=True)
class SqlStatement:
    index: int
    text: str

    @property
    def normalized(self) -> str:
        return re.sub(r"\s+", " ", re.sub(r"--[^\n]*", "", self.text)).strip()

    def first_table(self) -> str | None:
        m = re.search(r"\bFROM\s+([\w.]+)", self.normalized, re.IGNORECASE)
        return m.group(1) if m else None

    def where_clause(self) -> str:
        m = re.search(r"\bWHERE\b(.*?)" + CLAUSE_END, self.normalized, re.IGNORECASE)
        return m.group(1) if m else ""

    def equality_columns(self) -> list[str]:
        cols = re.findall(COL + r"\s*(?:=|\bIN\b)\s*", self.where_clause(), re.IGNORECASE)
        return [c for c in dict.fromkeys(cols) if c.upper() not in SQL_KEYWORDS]

    def range_columns(self) -> list[str]:
        cols = re.findall(
            COL + r"\s*(?:<=|>=|<|>|\bBETWEEN\b|\bLIKE\s+'[^%])", self.where_clause(), re.IGNORECASE
        )
        return [
            c
            for c in dict.fromkeys(cols)
            if c not in self.equality_columns() and c.upper() not in SQL_KEYWORDS
        ]

    def order_columns(self) -> list[str]:
        m = re.search(
            r"\bORDER\s+BY\s+(.*?)(?=\bLIMIT\b|\bOFFSET\b|$)", self.normalized, re.IGNORECASE
        )
        return [re.sub(r"^\w+\.", "", c.split()[0]) for c in m.group(1).split(",")] if m else []


class SqlSplitter:
    def split(self, text: str) -> list[SqlStatement]:
        parts, buf, quote = [], [], None
        for ch in text:
            if ch in ("'", '"') and quote in (None, ch):
                quote = None if quote else ch
            if ch == ";" and quote is None:
                parts.append("".join(buf))
                buf = []
            else:
                buf.append(ch)
        parts.append("".join(buf))
        stmts = [
            p.strip() for p in parts if re.search(r"\b(SELECT|UPDATE|DELETE)\b", p, re.IGNORECASE)
        ]
        return [SqlStatement(i + 1, s) for i, s in enumerate(stmts)]


@dataclass(frozen=True)
class Advice:
    rule_id: str
    statement: int
    problem: str
    fix: str


class AntiPatternRule(ABC):
    rule_id: str

    @abstractmethod
    def check(self, stmt: SqlStatement) -> Advice | None: ...


class _RegexRule(AntiPatternRule):
    pattern: re.Pattern[str]
    problem: str
    fix: str
    where_only: bool = False

    def check(self, stmt: SqlStatement) -> Advice | None:
        target = stmt.where_clause() if self.where_only else stmt.normalized
        return (
            Advice(self.rule_id, stmt.index, self.problem, self.fix)
            if self.pattern.search(target)
            else None
        )


class SelectStarRule(_RegexRule):
    rule_id, pattern = "SQ001", re.compile(r"\bSELECT\s+(?:DISTINCT\s+)?\*", re.IGNORECASE)
    problem, fix = (
        "SELECT * で不要列を取得",
        "必要な列を列挙（カバリングインデックスの余地も生まれる）",
    )


class LeadingWildcardRule(_RegexRule):
    rule_id, pattern = "SQ002", re.compile(r"\bLIKE\s+'%", re.IGNORECASE)
    problem, fix = (
        "前方ワイルドカード LIKE は B-tree インデックスが使えない",
        "全文検索 / pg_trgm（GIN）/ 検索エンジンを検討",
    )


class FunctionOnColumnRule(_RegexRule):
    rule_id, where_only = "SQ003", True
    pattern = re.compile(
        r"\b(LOWER|UPPER|DATE|YEAR|MONTH|SUBSTR(?:ING)?|CAST|COALESCE|TRIM)\s*\(\s*\w+",
        re.IGNORECASE,
    )
    problem, fix = (
        "WHERE 句で列に関数を適用（インデックスが効かない）",
        "条件を列側を裸にした範囲条件へ書き換えるか、式インデックスを作成",
    )


class NotInSubqueryRule(_RegexRule):
    rule_id, pattern = "SQ004", re.compile(r"\bNOT\s+IN\s*\(\s*SELECT\b", re.IGNORECASE)
    problem, fix = (
        "NOT IN (サブクエリ) は NULL で結果が空になる危険と性能問題",
        "NOT EXISTS か LEFT JOIN ... IS NULL へ",
    )


class LargeOffsetRule(AntiPatternRule):
    rule_id = "SQ005"

    def check(self, stmt: SqlStatement) -> Advice | None:
        m = re.search(r"\bOFFSET\s+(\d+)|\bLIMIT\s+(\d+)\s*,", stmt.normalized, re.IGNORECASE)
        offset = int(m.group(1) or m.group(2)) if m else 0
        if offset >= 1000:
            return Advice(
                self.rule_id,
                stmt.index,
                f"OFFSET {offset}: 読み飛ばし行も走査される",
                "キーセットページネーション（WHERE id > :last_id ORDER BY id LIMIT n）へ",
            )
        return None


class OrConditionRule(AntiPatternRule):
    rule_id = "SQ006"

    def check(self, stmt: SqlStatement) -> Advice | None:
        where = stmt.where_clause()
        cols = {c.lower() for c in re.findall(COL + r"\s*=", where)}
        if re.search(r"\bOR\b", where, re.IGNORECASE) and len(cols) > 1:
            return Advice(
                self.rule_id,
                stmt.index,
                "異なる列の OR 条件でインデックスが効きにくい",
                "UNION ALL への分割、または各列のインデックス + 実行計画で Bitmap/Index Merge を確認",
            )
        return None


@dataclass(frozen=True)
class IndexCandidate:
    statement: int
    table: str
    columns: tuple[str, ...]

    def ddl(self, dialect: str) -> str:
        name = f"idx_{self.table.split('.')[-1]}_{'_'.join(self.columns)}"[:63]
        concurrently = " CONCURRENTLY" if dialect == "postgres" else ""
        return f"CREATE INDEX{concurrently} {name} ON {self.table} ({', '.join(self.columns)});"


class IndexAdvisor:
    def suggest(self, stmt: SqlStatement) -> IndexCandidate | None:
        table = stmt.first_table()
        cols = stmt.equality_columns() + stmt.range_columns()[:1]  # 範囲条件は 1 列まで有効
        cols += [c for c in stmt.order_columns() if c not in cols]
        return IndexCandidate(stmt.index, table, tuple(cols[:4])) if table and cols else None


class SqlOptimizer:
    def __init__(self, rules: list[AntiPatternRule], advisor: IndexAdvisor) -> None:
        self.rules, self.advisor = rules, advisor

    def run(self, text: str) -> tuple[list[SqlStatement], list[Advice], list[IndexCandidate]]:
        stmts = SqlSplitter().split(text)
        advices = [a for s in stmts for r in self.rules if (a := r.check(s))]
        indexes = [c for s in stmts if (c := self.advisor.suggest(s))]
        return stmts, advices, indexes


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--dialect", choices=["postgres", "mysql"], default="postgres")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args()
    rules = [
        SelectStarRule(),
        LeadingWildcardRule(),
        FunctionOnColumnRule(),
        NotInSubqueryRule(),
        LargeOffsetRule(),
        OrConditionRule(),
    ]
    stmts, advices, indexes = SqlOptimizer(rules, IndexAdvisor()).run(
        args.source.read_text(encoding="utf-8")
    )
    print(
        f"対象ステートメント: {len(stmts)} 件\n\n## アンチパターン\n| # | ルール | 問題 | 改善 |\n|---|---|---|---|"
    )
    for a in advices:
        print(f"| {a.statement} | {a.rule_id} | {a.problem} | {a.fix} |")
    print("\n## インデックス候補（既存インデックスと実行計画で要検証）")
    for c in indexes:
        print(f"- #{c.statement}: `{c.ddl(args.dialect)}`")
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## 出力フォーマット
```markdown
## SQL 最適化レポート
### クエリ #n
- 問題（実行計画の該当箇所を引用）
- 書き換え後 SQL
- インデックス DDL
- トレードオフ（書き込み・容量・ロック）
- 検証手順（EXPLAIN ANALYZE の比較）
```

## 制約・注意
- 実行計画なしの提案は仮説にすぎない。必ず `EXPLAIN ANALYZE` での比較を検証手順に含める。
- 既存インデックスとの重複（左端一致で包含されるもの）は DDL を受け取って Claude が確認する。
- 正規表現による軽量解析のため、CTE・ネストしたサブクエリ・ウィンドウ関数を含むクエリは抽出が不完全になる。

## バージョン管理（SemVer）
- MAJOR: 出力形式・CLI の非互換変更
- MINOR: ルール・方言対応の追加
- PATCH: 抽出ロジックの修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-10-13 | 初版（記事の概要から推測して実装） |
