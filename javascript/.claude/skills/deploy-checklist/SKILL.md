---
name: deploy-checklist
description: 本番デプロイ前の確認項目をチェックリスト形式で提示する。チームの過去の障害事例を反映する。「デプロイ前チェック」「/deploy-checklist」で使用。
metadata:
  version: "1.0.0"
---

# deploy-checklist

## 概要
共通の確認項目に、リポジトリの構成（依存関係、フロントエンド、DB マイグレーション、コンテナ、環境変数、フィーチャーフラグ、npm パッケージ）から自動で項目を追加し、さらに **チームの過去の障害事例（`incidents.md`）** を反映したデプロイ前チェックリストを生成する。網羅的な汎用リストより、自チームの経験が詰まった項目を優先する。

## 使うタイミング
- 本番リリース前、npm への公開前、リリース判定会議の準備
- `/deploy-checklist`

## 手順
1. スキルフォルダの `incidents.md` を読む（なければ作成を提案）。書式:
   ```markdown
   - [migration] 大規模テーブルへの ALTER でロック待ちが発生 → 事前に行数とロック方式を確認する
   - [env] 本番の環境変数追加漏れで起動失敗 → 新規キーが本番に登録済みか確認する
   ```
   タグは `general`（常に表示）か、構成の名前 `dependency` / `frontend` / `migration` / `container` / `env` / `flag` / `npm`。構成が検出されたものだけ表示される。
2. 補助スクリプトでチェックリストを生成する。
   ```bash
   node .claude/skills/deploy-checklist/scripts/deploy-checklist.mjs
   ```
3. 今回の差分（`git diff <base>...HEAD`）を読み、変更内容固有のリスク項目を追加する。
4. 各項目に担当者・確認結果を記入できる形で提示する。**Claude 自身はデプロイも npm publish も実行しない。**
5. デプロイ後に新たな障害があれば `incidents.md` への追記を提案する（スキルを育てる）。

## 出力フォーマット
```markdown
# デプロイ前チェックリスト（<リリース名>）
## デプロイ前
- [ ] 項目 _（出典）_
## デプロイ中
## デプロイ後
## 今回の変更固有のリスク（Claude 追加分）
```

## 制約・注意
- 汎用項目だけでは価値が低い。`incidents.md` の整備を強く推奨する。
- モノレポでは対象パッケージのディレクトリを `--repo` に渡す。
- チェックリストの完了判定は人が行う。

## バージョン管理（SemVer）
- MAJOR: `incidents.md` 書式・出力形式の非互換変更
- MINOR: 構成の検出・項目の追加（`deploy-checklist.mjs` の `FACTS` / `ITEMS`）
- PATCH: 項目文言・検出パターンの修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の deploy-checklist 1.0.0 を移植。Node.js・フロントエンド・npm の項目を追加） |
