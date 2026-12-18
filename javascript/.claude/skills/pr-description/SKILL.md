---
name: pr-description
description: リポジトリの PR テンプレートに沿って、コミット履歴と変更ファイルから PR の説明文を作成する。「PR の説明書いて」「/pr-description」で使用。
metadata:
  version: "1.0.0"
---

# pr-description

## 概要
`.github/pull_request_template.md` などの PR テンプレートを読み込み、見出しごとに「概要」「変更内容」「テスト」「関連 Issue」などを埋めた説明文を作る。機械的に集められる情報（コミット一覧、変更ファイル、Issue 番号）はスクリプトが埋め、変更の意図・レビュー観点・影響範囲は Claude が差分を読んで書く。

## 使うタイミング
- PR 作成前
- `/pr-description [--base main]`

## 手順
1. 補助スクリプトでテンプレートに沿った下書きを得る（テンプレートがなければ既定の 5 見出し）。
   ```bash
   node .claude/skills/pr-description/scripts/pr-description.mjs --base main
   ```
2. `git diff <base>...HEAD` を読み、`TODO` の箇所を書く。
   - 概要: なぜこの変更が必要か（What より Why）
   - レビュー観点: 特に見てほしい箇所、判断に迷った点
   - 影響範囲・リスク: 追加した依存とその理由、バンドルサイズ、対応ブラウザ / Node.js の版、スクリーンショットが必要な UI 変更の有無
3. テンプレートのチェックボックスは、確認できたものだけチェックする。未確認の項目を勝手にチェックしない。
4. 完成した本文を提示する。`gh pr create` 等の実行はユーザーの確認後に行う。

## 出力フォーマット
- PR テンプレートの見出し構成そのままの Markdown
- PR タイトル案（Conventional Commits 形式、72 文字以内）を冒頭に添える

## 制約・注意
- 見出しの判定はキーワード一致（日本語・英語）。該当しない見出しはテンプレート本文を残し、本文がなければ `TODO` になる。
- Issue 番号はブランチ名・コミット件名から抽出（`#123` / `PROJ-123`）。誤検出がありうるため確認する。

## バージョン管理（SemVer）
- MAJOR: 既定テンプレート・出力構成の非互換変更
- MINOR: 見出し対応の追加（`pr-description.mjs` の `FILLERS`）
- PATCH: 抽出・判定ロジックの修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の pr-description 1.0.0 を移植） |
