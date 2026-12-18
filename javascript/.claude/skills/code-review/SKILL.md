---
name: code-review
description: JavaScript / TypeScript のコードを、可読性・正しさ・セキュリティ・パフォーマンスの観点で統一的にレビューする。「レビューして」「/code-review」で使用。
metadata:
  version: "1.0.0"
---

# code-review

## 概要
レビュー観点を統一し、誰がレビューしても同じ粒度の指摘が出るようにする。機械的に判定できる部分は補助スクリプトで検出し、設計判断や文脈依存の指摘は Claude が行う。

## 使うタイミング
- PR・差分・指定ファイルのレビュー依頼
- `/code-review [パス]`

## 手順
1. 同じフォルダの [checklist.md](checklist.md) を読む。「§4 チーム固有の規約」と「§5 よくある指摘パターン」を最優先の観点とする。
2. 対象を確定する（引数のパス、なければ `git diff --name-only` の変更ファイル）。
3. 補助スクリプトで機械的な所見を得る。
   ```bash
   node .claude/skills/code-review/scripts/review.mjs <ファイル ...>
   ```
4. 所見を起点に、`checklist.md` の §1〜§3 に沿って以下を確認する。
   - 可読性: 責務の分離、命名の意図、コメントと実装の乖離
   - 正しさ: await 漏れ、`this` の喪失、破壊的変更、null / undefined の扱い
   - セキュリティ: 入力検証、認可漏れ、秘密情報の扱い
   - パフォーマンス: 計算量、I/O の回数、不要な再レンダー
5. 「出力フォーマット」に従い、重大度順に報告する。指摘には必ず根拠（行番号）と修正案を付け、該当する checklist の項目番号（例: `P-02`）があれば併記する。
6. 同じ指摘を 2 回以上した場合は、`checklist.md` の §4 か §5 への追記をユーザーに提案する（スキルを育てる）。

## 検出ルール
| ID | 重大度 | 内容 |
|---|---|---|
| CR001 | Medium | 50 行を超える関数（テストファイルを除く） |
| CR002 | Low | 4 段を超えるネスト |
| CR003 | High | 秘密情報のハードコード |
| CR004 | Low | 多重ループ（`map` / `forEach` などを含む） |
| CR005 | Medium | 空の `catch`（理由のコメントがあれば除く） |
| CR006 | Low | `==` / `!=`（`== null` を除く） |
| CR007 | Low | `var` |
| CR008 | Medium | `forEach(async ...)` |
| CR009 | Medium | `debugger` の残留 |

ルールは `review.mjs` の `RULES` 配列にデータとして並ぶ。`{ id, category, severity, check(src) }` を足せば追加できる。ESLint で同じ規則を有効にしているプロジェクトでは、ESLint の結果を優先する。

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
- 検出は軽量スキャナによるヒューリスティックで、誤検知・見逃しを含む。結果をそのまま結論にしない。
- 終了コード: High があれば 1（CI での利用を想定）、引数の誤りは 2。

## バージョン管理（SemVer）
- MAJOR: 出力フォーマット・CLI 引数・終了コードの非互換変更
- MINOR: ルール・チーム規約の追加
- PATCH: 誤検知修正・文言修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の code-review 1.2.0 を JS/TS 用に移植） |
