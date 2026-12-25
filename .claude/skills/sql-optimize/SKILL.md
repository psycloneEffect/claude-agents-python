---
name: sql-optimize
description: Suggests improvements for slow queries and reviews index design. Use for "make this SQL faster", "check the indexes" or "/sql-optimize".
metadata:
  version: "1.0.0"
---

# sql-optimize

## Overview
Detects SQL that can't use indexes (leading-wildcard LIKE, functions applied to columns, comparisons that cause implicit type conversion, etc.) in SQL files and slow query logs, and suggests index candidates from the WHERE / JOIN / ORDER BY columns. The final decision rests on the execution plan (`EXPLAIN` / `EXPLAIN ANALYZE`).

## When to use
- Improving slow queries, reviewing index design for new tables and queries
- `/sql-optimize <.sql file or log> [--dialect postgres|mysql]`

## Steps
1. Get the target queries and, if possible, the following from the user: the DDL (existing indexes), table row counts and `EXPLAIN ANALYZE` output.
2. Run the script below as `scripts/sql_optimize.py` to get anti-patterns and index candidates.
3. Claude reads the execution plan and identifies the bottleneck (Seq Scan / filesort / misestimated row counts).
4. For each improvement, show the rewritten SQL, the DDL for added / changed indexes, and the trade-offs in write performance and storage.
5. For creating indexes on a production DB, state the locking impact (`CREATE INDEX CONCURRENTLY` for PostgreSQL, whether Online DDL applies for MySQL) and leave running it to the user.

## Design (OOP)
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
- Index candidates follow the general rule for composite indexes: equality columns → range columns → ORDER BY columns.
- A lightweight implementation without a full SQL parser. Claude covers complex CTEs and subqueries.

## Implementation (helper script: scripts/sql_optimize.py)
```python
#!/usr/bin/env python3
"""sql-optimize helper script: detects SQL anti-patterns and suggests index candidates."""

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
                # Don't let quotes or ; inside line comments break the splitting (normalized removes the comment text)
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
        "SELECT * fetches unneeded columns",
        "List the columns you need (this also makes covering indexes possible)",
    )


class LeadingWildcardRule(_RegexRule):
    rule_id, pattern = "SQ002", re.compile(r"\bLIKE\s+'%", re.IGNORECASE)
    problem, fix = (
        "A leading-wildcard LIKE cannot use a B-tree index",
        "Consider full-text search / pg_trgm (GIN) / a search engine",
    )


class FunctionOnColumnRule(_RegexRule):
    rule_id, where_only = "SQ003", True
    pattern = re.compile(
        r"\b(LOWER|UPPER|DATE|YEAR|MONTH|SUBSTR(?:ING)?|CAST|COALESCE|TRIM)\s*\(\s*\w+",
        re.IGNORECASE,
    )
    problem, fix = (
        "A function is applied to a column in WHERE (the index is not used)",
        "Rewrite it as a range condition on the bare column, or create an expression index",
    )


class NotInSubqueryRule(_RegexRule):
    rule_id, pattern = "SQ004", re.compile(r"\bNOT\s+IN\s*\(\s*SELECT\b", re.IGNORECASE)
    problem, fix = (
        "NOT IN (subquery) returns nothing if there is a NULL, and performs poorly",
        "Use NOT EXISTS or LEFT JOIN ... IS NULL",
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
                f"OFFSET {offset}: skipped rows are scanned too",
                "Use keyset pagination (WHERE id > :last_id ORDER BY id LIMIT n)",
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
                "OR conditions on different columns make indexes less effective",
                "Split into UNION ALL, or index each column and check for Bitmap/Index Merge in the execution plan",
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
        cols = stmt.equality_columns() + stmt.range_columns()[:1]  # Only the first range condition can use the index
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
        f"Statements: {len(stmts)}\n\n## Anti-patterns\n| # | Rule | Problem | Improvement |\n|---|---|---|---|"
    )
    for a in advices:
        print(f"| {a.statement} | {a.rule_id} | {a.problem} | {a.fix} |")
    print("\n## Index candidates (check against existing indexes and the execution plan)")
    for c in indexes:
        print(f"- #{c.statement}: `{c.ddl(args.dialect)}`")
    return 0


if __name__ == "__main__":
    sys.exit(main())
```

## Output format
```markdown
## SQL optimization report
### Query #n
- Problem (quoting the relevant part of the execution plan)
- Rewritten SQL
- Index DDL
- Trade-offs (writes, storage, locks)
- How to verify (comparing EXPLAIN ANALYZE)
```

## Constraints and notes
- Suggestions made without an execution plan are only hypotheses. Always include an `EXPLAIN ANALYZE` comparison in the verification steps.
- To find overlap with existing indexes (those covered by a leftmost prefix), Claude checks the DDL you provide.
- The analysis is a lightweight regex-based one, so extraction is incomplete for queries with CTEs, nested subqueries or window functions.

## Versioning (SemVer)
- MAJOR: incompatible changes to the output format or CLI
- MINOR: new rules or dialects
- PATCH: fixes to extraction logic

| Version | Date | Changes |
|---|---|---|
| 1.0.0 | 2026-10-13 | Initial release (implemented by inference from the summary of an article) |
