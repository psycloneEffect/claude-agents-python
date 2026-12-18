---
name: commit-msg
description: ステージ済みの変更内容から Conventional Commits 規約に沿ったコミットメッセージを生成する。「コミットメッセージ作って」「/commit-msg」で使用。
metadata:
  version: "1.0.0"
---

# commit-msg

## 概要
`git diff --cached` の変更ファイルからコミット種別（feat / fix / docs / test / ci / build など）とスコープを推定し、規約に沿ったメッセージの枠を作る。件名の「何を・なぜ」は Claude が差分本文を読んで書く。生成したメッセージは規約チェックを通してから提示する。

## 使うタイミング
- コミット直前
- `/commit-msg`

## 手順
1. ステージ済みの変更がなければ、その旨を伝えて終了する（勝手に `git add` しない）。
2. 補助スクリプトで推定種別・スコープ・テンプレートを得る。
   ```bash
   node .claude/skills/commit-msg/scripts/commit-msg.mjs
   ```
3. `git diff --cached` を読み、以下を書く。
   - 件名: 命令形・現在形、何をしたか（72 文字以内、末尾に句点なし）
   - 本文: なぜ変更したか、代替案を採らなかった理由（必要な場合のみ）
   - 破壊的変更があれば `!` と `BREAKING CHANGE:` フッター
4. 変更が複数の目的を含む場合は、コミット分割を提案する。`package.json` だけ、またはロックファイルだけがステージされている場合は、もう一方の入れ忘れを確認する。
5. 規約チェックを通し、メッセージを提示する。**コミットの実行はユーザーが行う。**
   ```bash
   node .claude/skills/commit-msg/scripts/commit-msg.mjs --validate "feat(auth): add SSO login"
   ```

## 出力フォーマット
```text
feat(auth): add SSO login via OIDC

既存のパスワード認証に加えて、社内 IdP 連携のため OIDC を追加。
```
- 日本語・英語はリポジトリの既存コミット（`git log -20 --oneline`）の言語に合わせる。

## 制約・注意
- 種別推定はファイルパスのみに基づく。`fix` と `refactor` の区別は差分の内容を読まないと判断できない。
- モノレポでは `packages/<名前>` / `apps/<名前>` の名前をスコープにする。
- commitlint 等の設定（`commitlint.config.*`）がリポジトリにある場合は、その規約を優先する。

## バージョン管理（SemVer）
- MAJOR: 許可 type やヘッダー規約の非互換変更
- MINOR: 推定ルールの追加（`commit-msg.mjs` の `TYPE_RULES`）
- PATCH: 推定・検証ロジックの修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の commit-msg 1.0.0 を JS/TS のファイル構成用に移植） |
