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
        return (
            [re.sub(r"^\w+\.", "", c.split()[0]) for c in m.group(1).split(",") if c.strip()]
            if m
            else []
        )


class SqlSplitter:
    def split(self, text: str) -> list[SqlStatement]:
        parts: list[str] = []
        buf: list[str] = []
        quote: str | None = None
        i = 0
        while i < len(text):
            ch = text[i]
            if quote is None and text.startswith("--", i):
                # 行コメント内の引用符や ; で分割を狂わせない（コメント本文は normalized が除去する）
                end = text.find("\n", i)
                end = len(text) if end == -1 else end
                buf.append(text[i:end])
                i = end
                continue
            if quote is None and text.startswith("/*", i):
                end = text.find("*/", i + 2)
                buf.append(" ")
                i = len(text) if end == -1 else end + 2
                continue
            i += 1
            if ch in ("'", '"') and quote in (None, ch):
                quote = None if quote else ch
            if ch == ";" and quote is None:
                parts.append("".join(buf))
                buf = []
            else:
                buf.append(ch)
        parts.append("".join(buf))
        stmts = [
            p.strip()
            for p in parts
            if re.search(r"\b(SELECT|UPDATE|DELETE)\b", re.sub(r"--[^\n]*", "", p), re.IGNORECASE)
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
