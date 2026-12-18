---
name: readme-update
description: 変更内容（git 差分）に合わせて README の更新が必要な箇所を特定し更新する。「README 更新して」「/readme-update」で使用。
metadata:
  version: "1.0.0"
---

# readme-update

## 概要
基準ブランチからの変更ファイルを分析し、README のどのセクション（インストール・設定・使い方・開発手順等）に影響するかを判定する。README に書かれた npm スクリプトが `package.json` に実在するかも確認する。文章の更新は Claude が差分の中身を読んで行う。

## 使うタイミング
- PR 作成前、依存関係・環境変数・公開 API・npm スクリプトを変えたとき
- `/readme-update [--base main]`

## 手順
1. 補助スクリプトで更新計画（影響セクション一覧）を得る。
   ```bash
   node .claude/skills/readme-update/scripts/readme-update.mjs --base main
   ```
2. 各影響について `git diff <base>...HEAD -- <ファイル>` を読み、README の該当セクションを更新する。
   - セクションが存在しない場合は追加を提案（勝手に構成を大きく変えない）
   - `package.json` は、依存・`engines`・`scripts`・`exports`・`bin` のどれが変わったかで影響先が違う
3. コマンド例・バージョン番号・環境変数名は差分と完全一致させる。
4. 変更後の README 差分をユーザーに提示する。

## 出力フォーマット
- 更新計画の表（上記スクリプト出力）
- README の unified diff
- 更新しなかった影響項目とその理由

## 制約・注意
- コミット済みの差分（`<base>...HEAD`）だけを見る。未コミットの変更は対象外。
- ファイル名パターンによる判定のため、機能追加そのもの（新しい API 等）は検出できない。Claude がコミット内容から判断する。
- README に存在しない機能説明を創作しない。

## バージョン管理（SemVer）
- MAJOR: CLI 引数・出力の非互換変更
- MINOR: 影響ルールの追加（`readme-update.mjs` の `IMPACTS`）
- PATCH: パターン・キーワードの修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の readme-update 1.0.0 を移植。npm スクリプトの実在確認を追加） |
