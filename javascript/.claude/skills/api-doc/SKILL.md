---
name: api-doc
description: Express / Fastify / Hono / NestJS / Next.js などのルーティング定義からエンドポイントを抽出し OpenAPI 仕様書のドラフトを生成する。「API 仕様書を作って」「OpenAPI 生成」「/api-doc」で使用。
metadata:
  version: "1.0.0"
---

# api-doc

## 概要
ルーティング定義からメソッド・パス・パスパラメータを抽出し、OpenAPI 3.1 のドラフト（JSON）を生成する。リクエスト/レスポンススキーマ、説明文、エラーレスポンスは Claude がハンドラ実装を読んで補完する。

## 使うタイミング
- API 仕様書がない既存サービスの文書化、フロントエンドとの I/F 合意
- `/api-doc [パス] [--title "Service API"]`

## 対応フレームワーク
| フレームワーク | 読み取る書き方 |
|---|---|
| Express / Koa Router | `router.get('/path', handler)`、`router.route('/path').get(...)`、同じファイル内の `app.use('/api', router)` |
| Fastify | `fastify.get(...)`、`fastify.route({ method, url, handler })` |
| Hono / Elysia | `app.get(...)`、`new Hono().get(...).post(...)` |
| NestJS | `@Controller` + `@Get` など |
| Next.js（App Router） | `app/**/route.ts` の `GET` / `POST` などの export |

## 手順
1. フレームワークが OpenAPI を自動生成できる場合（`@nestjs/swagger`、`@fastify/swagger`、`@hono/zod-openapi`、tsoa 等）はそれを優先し、本スキルは補完に使う。
2. 補助スクリプトでドラフトを得る。抽出数と、未反映のルーター接頭辞は標準エラーに出る。
   ```bash
   node .claude/skills/api-doc/scripts/api-doc.mjs src --title "Service API" > openapi.json
   ```
3. 標準エラーに「別ファイルのルーターに付く接頭辞」が出たら、該当するパスに手動で付与する。
4. 各オペレーションについてハンドラを読み、以下を補完する。
   - `requestBody` / `responses` のスキーマ（Zod・TypeBox・class-validator・型定義から）
   - 認証要否（`security`）、エラーレスポンス（400/401/403/404/422/500）
5. 生成物を保存し、未確定項目を一覧で報告する。

## 出力フォーマット
- `openapi.json`（OpenAPI 3.1.0）
- Markdown で「エンドポイント一覧」「スキーマ未確定の項目」「認証要否が不明な項目」

## 制約・注意
- ルーターの変数は、宣言（`express()` など）か名前（`app` / `fastify` / `server` / `〜router` / `〜routes`）で判定する。独自の名前はファイル内に宣言がないと拾えない。
- 動的に登録されるルート、tRPC、GraphQL、Next.js の Pages Router（`pages/api`）は対象外。
- パスパラメータの型は一律 `string`。実装に合わせて修正する。

## バージョン管理（SemVer）
- MAJOR: 出力する OpenAPI バージョンの変更、CLI の非互換変更
- MINOR: フレームワーク対応の追加、別ファイルの接頭辞解決などの機能追加
- PATCH: 抽出の不具合修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の api-doc 1.0.0 を JS/TS のフレームワーク用に移植） |
