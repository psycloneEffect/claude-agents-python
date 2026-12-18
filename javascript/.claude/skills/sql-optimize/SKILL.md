---
name: sql-optimize
description: スロークエリの改善提案とインデックス設計レビューを行う。JS/TS に埋め込まれた SQL も対象。「SQL を速くして」「インデックス見て」「/sql-optimize」で使用。
metadata:
  version: "1.0.0"
---

# sql-optimize

## 概要
SQL ファイル・スロークエリログ・JS/TS 内の SQL 文字列から、インデックスが効かない書き方（前方ワイルドカード LIKE、列への関数適用など）を検出し、WHERE / ORDER BY の列からインデックス候補を提案する。最終判断は実行計画（`EXPLAIN` / `EXPLAIN ANALYZE`）で行う。

## 使うタイミング
- スロークエリの改善、新規テーブル・クエリのインデックス設計レビュー
- `/sql-optimize <.sql / ログ / JS・TS のパス> [--dialect postgres|mysql]`

## 手順
1. 対象クエリと、可能なら以下をユーザーから取得する: DDL（既存インデックス）、テーブル行数、`EXPLAIN ANALYZE` の結果。
2. 補助スクリプトでアンチパターンとインデックス候補を得る。
   ```bash
   node .claude/skills/sql-optimize/scripts/sql-optimize.mjs queries.sql
   node .claude/skills/sql-optimize/scripts/sql-optimize.mjs src/repositories --dialect mysql
   ```
3. ORM が組み立てる SQL はソースに現れない。実際の SQL をログに出してから渡す。
   - Prisma: `new PrismaClient({ log: ['query'] })`
   - Drizzle: `drizzle(client, { logger: true })`、個別のクエリは `.toSQL()`
   - TypeORM: `logging: ['query']` / Knex: `.toSQL()` または `debug: true`
4. 実行計画を読み、ボトルネック（Seq Scan / filesort / 推定行数のずれ）を特定する。
5. 改善案ごとに「書き換え後 SQL」「追加/変更インデックスの DDL と、ORM のスキーマ定義での書き方」「書き込み性能・容量へのトレードオフ」を示す。
6. 本番 DB でのインデックス作成は、ロックの影響（PostgreSQL は `CREATE INDEX CONCURRENTLY`、MySQL は Online DDL 可否）を明記し、実行はユーザーに委ねる。

## インデックス候補の組み方
「等価条件列 → 範囲条件列（1 列まで）→ ORDER BY 列」の順で複合インデックスを組む一般則に従う。

## 出力フォーマット
```markdown
## SQL 最適化レポート
### クエリ #n
- 問題（実行計画の該当箇所を引用）
- 書き換え後 SQL
- インデックス DDL / ORM のスキーマ定義
- トレードオフ（書き込み・容量・ロック）
- 検証手順（EXPLAIN ANALYZE の比較）
```

## 制約・注意
- 実行計画なしの提案は仮説にすぎない。必ず `EXPLAIN ANALYZE` での比較を検証手順に含める。
- 既存インデックスとの重複（左端一致で包含されるもの）は DDL を受け取って確認する。
- 正規表現による軽量解析のため、CTE・ネストしたサブクエリ・ウィンドウ関数を含むクエリは抽出が不完全になる。
- `CREATE INDEX CONCURRENTLY` はトランザクション内で実行できない。トランザクションで包むマイグレーションツールでは設定が必要。

## バージョン管理（SemVer）
- MAJOR: 出力形式・CLI の非互換変更
- MINOR: ルール・方言対応の追加
- PATCH: 抽出ロジックの修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の sql-optimize 1.0.0 を移植。JS/TS 内の SQL 抽出に対応） |
