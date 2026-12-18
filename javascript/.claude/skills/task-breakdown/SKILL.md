---
name: task-breakdown
description: 大きなタスクをサブタスクに分解し、検証した上で Issue 化する（Markdown または gh コマンドとして出力）。「タスク分解して」「Issue に切って」「/task-breakdown」で使用。
metadata:
  version: "1.0.0"
---

# task-breakdown

## 概要
大きなタスク（エピック）を、1 Issue = 1 PR で完結する粒度のサブタスクに分解する。分解そのものは Claude が要件とコードベースから行い、その結果を JSON で受け取ったスクリプトが **粒度・完了条件・依存関係の循環** を検証してから Issue 形式に出力する。

## 使うタイミング
- 新機能の着手前、見積もり、スプリント計画
- `/task-breakdown <タスクの説明 or 要件ファイル>`

## 手順
1. 要件を読み、不明点（スコープ外、非機能要件、期限）があれば先にユーザーへ確認する。
2. 関連コードを調べ、以下の方針で分解して `tasks.json` を作る。
   - 葉タスクは 1 日（8h）以内、レビュー可能な単位
   - 各タスクに **完了条件（受け入れ条件）** を 1 つ以上
   - 依存関係は `depends_on` に ID で記述（スキーマ・型 → API → UI の順など）
3. 補助スクリプトで検証し、エラーがあれば分解をやり直す。
   ```bash
   node .claude/skills/task-breakdown/scripts/task-breakdown.mjs tasks.json
   node .claude/skills/task-breakdown/scripts/task-breakdown.mjs tasks.json --format gh
   ```
4. 出力（Markdown か `gh issue create` コマンド）をユーザーに提示する。**Issue の作成はユーザーの確認後**に行う。

入力 JSON の形式:
```json
{
  "id": "EPIC", "title": "注文履歴の CSV 出力",
  "children": [
    {"id": "T1", "title": "注文履歴取得クエリに期間条件を追加", "estimate_h": 4,
     "acceptance": ["期間外の注文が含まれない"], "labels": ["backend"]},
    {"id": "T2", "title": "CSV エクスポート API", "estimate_h": 6, "depends_on": ["T1"],
     "acceptance": ["Content-Type が text/csv", "10 万件で 5 秒以内"]}
  ]
}
```

## 出力フォーマット
- `--format markdown`: 合計見積もり、着手順、各サブタスク（完了条件チェックリスト・依存・見積もり）
- `--format gh`: `gh issue create` コマンド列（bash 用。実行前にユーザーが確認）

## 制約・注意
- 見積もりは Claude の推定値であり、チームの実績値で補正が必要。
- 依存は葉タスク間のみ指定可能（エピック単位の依存は非対応）。
- 終了コード: 検証エラーは 1、JSON の不備は 2。

## バージョン管理（SemVer）
- MAJOR: 入力 JSON スキーマ・出力形式の非互換変更
- MINOR: 検証・出力形式（Jira 等）の追加
- PATCH: 検証ロジックの修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の task-breakdown 1.0.0 を移植） |
