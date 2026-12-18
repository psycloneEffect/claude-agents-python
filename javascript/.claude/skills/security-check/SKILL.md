---
name: security-check
description: OWASP Top 10 の観点で JavaScript / TypeScript のセキュリティリスクを洗い出す。「脆弱性チェック」「セキュリティレビュー」「/security-check」で使用。
metadata:
  version: "1.0.0"
---

# security-check

## 概要
OWASP Top 10 のカテゴリに沿って、インジェクション・XSS・プロトタイプ汚染・認証不備・設定ミスなどのリスクを洗い出す。パターンで拾える危険な書き方はスクリプトで検出し、認可設計やビジネスロジックの欠陥は Claude が文脈から判断する。

## 使うタイミング
- リリース前のセキュリティ確認、外部入力を扱うコードの変更時
- `/security-check [パス]`

## 手順
1. 補助スクリプトを実行する（JS / TS / JSX / TSX / Vue / Svelte / Astro が対象）。
   ```bash
   node .claude/skills/security-check/scripts/security-check.mjs <パス ...>
   ```
2. 各所見について、実際に悪用可能か（入力が外部由来か、サニタイズ済みか）をデータフローを追って判定し、誤検知を除外する。
3. スクリプトで検出できない以下を確認する。
   - A01 アクセス制御: エンドポイント・Server Actions ごとの認可チェック、IDOR
   - A04 安全でない設計: レート制限、権限昇格の経路、CSRF 対策
   - A06 脆弱なコンポーネント: `npm audit --omit=dev` の結果、新規依存の install スクリプト、ロックファイルの差分
   - A09 ログ: 認証失敗の記録、ログへの機密情報出力
4. 「出力フォーマット」で報告する。攻撃シナリオと修正コードを必ず添える。

## 検出ルール
`security-check.mjs` の `RULES` 配列に、ID・OWASP カテゴリ・重大度・正規表現・説明を 1 件ずつ並べている。追加は配列に足すだけでよい。一致がコメント・文字列の中で始まる場合は自動で除外される。

| 分類 | 主な検出対象 |
|---|---|
| インジェクション | SQL の文字列組み立て、`eval` / `new Function`、`exec`、NoSQL 演算子、XSS（`innerHTML` / `dangerouslySetInnerHTML` / `v-html` / `{@html}`） |
| 暗号・認証 | MD5 / SHA-1、`Math.random` によるトークン、秘密情報の直書き、TLS 検証の無効化、`jwt.decode`、`localStorage` のトークン |
| アクセス制御 | パストラバーサル、オープンリダイレクト |
| その他 | プロトタイプ汚染、ワイルドカード CORS、SSRF |

## 出力フォーマット
```markdown
## セキュリティチェック結果
| 重大度 | OWASP | 場所 | リスク | 攻撃シナリオ | 修正案 |
### スクリプト対象外で確認した項目
- A01 / A04 / A06 / A09 の確認結果
```

## 制約・注意
- OWASP カテゴリ ID は Top 10 2021 版に準拠。最新版で番号・名称が変わっている可能性があるため、運用前に公式の最新版と突き合わせること。
- 入力を別の変数に受けてから使う書き方（`const { id } = req.params` の後の利用）は検出できない。Claude が追う。
- 本スキルは診断補助であり、ペネトレーションテストの代替ではない。
- 終了コード: High があれば 1、引数の誤りは 2。

## バージョン管理（SemVer）
- MAJOR: 出力フォーマット・終了コードの非互換変更、OWASP 版の切り替え
- MINOR: ルール追加
- PATCH: 正規表現の誤検知修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の security-check 1.0.0 を JS/TS 用に移植） |
