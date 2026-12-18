---
name: rollback-guide
description: 障害発生時のロールバック手順（ランブック）を生成する。「ロールバック手順」「切り戻し」「/rollback-guide」で使用。
metadata:
  version: "1.0.0"
---

# rollback-guide

## 概要
リポジトリのデプロイ方式と DB マイグレーションツールを検出し、切り戻しのランブックを生成する。障害時に迷わないよう、判断基準 → 実行コマンド → 確認手順を 1 本の手順書にまとめる。**コマンドは生成するのみで、Claude は実行しない。**

## 使うタイミング
- リリース前のランブック準備（推奨）、障害発生中の手順確認
- `/rollback-guide [--to <戻し先バージョン>]`

## 手順
1. 補助スクリプトでランブックの骨組みを生成する。
   ```bash
   node .claude/skills/rollback-guide/scripts/rollback-guide.mjs --to v1.2.3
   ```
2. プレースホルダ（`<namespace>` `<deployment-url>` など）を、リポジトリのマニフェストや CI 設定から埋める。不明なものは推測せず残す。
3. コマンドの書式は、プロジェクトで使っている CLI の版のヘルプで確認する。
4. DB マイグレーションを含むリリースでは、**コードだけ戻すと新スキーマと旧コードの不整合が起きないか** を差分から判定し、明記する。
5. 障害対応中に呼ばれた場合は、まず「ロールバックすべきか（ロールフォワードで直せるか）」の判断材料を簡潔に示す。

## 検出対象（優先順位順。最初の一致を採用）
- **デプロイ方式**: Kubernetes → Cloudflare Workers → Vercel → Netlify → Docker Compose → npm パッケージ → Git タグ + サーバー
- **マイグレーション**: Prisma → Drizzle → Knex → TypeORM → Sequelize

追加は `rollback-guide.mjs` の `DEPLOYMENTS` / `MIGRATIONS` に `{ label, detect, steps }` を足す。

## 出力フォーマット
- `docs/runbooks/rollback-<version>.md` として保存できる Markdown 手順書（判断基準 → DB → アプリ → 確認）

## 制約・注意
- 生成コマンドは本番環境に影響する。**Claude は実行せず、ユーザーが内容を確認して実行する。**
- マイグレーションとアプリを戻す順序は変更内容次第（カラム追加のみなら通常アプリ先、削除・リネームを伴う場合は要検討）。機械的に決めない。
- フロントエンドを戻しても、ブラウザや CDN に残った新しい版・Service Worker は戻らない。キャッシュの扱いを手順に加える。
- 設定ファイルのない Vercel などは検出できない。複数方式の併用は Claude が補足する。

## バージョン管理（SemVer）
- MAJOR: 手順書構成の非互換変更
- MINOR: デプロイ方式・マイグレーションツールの追加
- PATCH: コマンド・文言の修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の rollback-guide 1.0.0 を JS/TS のデプロイ先・ORM 用に移植） |
