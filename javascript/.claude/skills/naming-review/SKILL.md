---
name: naming-review
description: JavaScript / TypeScript の命名規則（camelCase / PascalCase / UPPER_SNAKE_CASE）の統一をチェックする。「命名チェック」「/naming-review」で使用。
metadata:
  version: "1.0.0"
---

# naming-review

## 概要
関数・変数・クラス・型の名前が規約に沿っているかを検査する。規約違反の機械判定はスクリプト、名前の「意味の妥当性」（`data`, `tmp`, `flag` のような曖昧名）は Claude が判断する。

## 使うタイミング
- 命名の揺れが気になるとき、新メンバーのコードレビュー
- `/naming-review [パス]`

## 手順
1. プロジェクト固有の規約（ESLint の `camelcase` / `@typescript-eslint/naming-convention`、`CLAUDE.md`）があれば読み、そちらを優先する。
2. 補助スクリプトを実行する。
   ```bash
   node .claude/skills/naming-review/scripts/naming-review.mjs <パス ...>
   ```
3. 追加で確認する: 曖昧名、略語の揺れ（`usr`/`user`）、真偽値の接頭辞（`is`/`has`）、イベントハンドラ（`onX` は props、`handleX` は実装）、フック（`use` で始まる）、単数・複数の不一致、ファイル名の規則の混在。
4. リネーム案は影響範囲（参照箇所数）とともに提示する。公開 API のリネームは破壊的変更である旨を明記。

## 既定の規約
| 種別 | 規約 |
|---|---|
| 関数・メソッド・`let` / `var` 変数 | camelCase |
| React などのコンポーネント、コンストラクタ関数 | camelCase または PascalCase |
| `const` | camelCase または UPPER_SNAKE_CASE（クラス・スキーマ・`require` の結果などは PascalCase も可） |
| クラス、TypeScript の `interface` / `type` / `enum` | PascalCase |

チーム規約に合わせる場合は `naming-review.mjs` の `POLICY` を変える。先頭の `_` `$` `#` は無視する。

## 出力フォーマット
```markdown
## 命名レビュー
### 規約違反
| 場所 | 種別 | 名前 | 期待規約 | 修正案 | 参照箇所数 |
### 意味的な改善提案
| 名前 | 問題 | 提案 |
```

## 制約・注意
- 引数名、分割代入で受けた名前、オブジェクトのキーは対象外（外部 API の仕様で決まることが多いため）。厳密さが必要なら ESLint を併用する。
- 終了コード: 違反があれば 1、引数の誤りは 2。

## バージョン管理（SemVer）
- MAJOR: デフォルト規約の変更、出力フォーマットの非互換変更
- MINOR: シンボル種別の追加
- PATCH: 抽出・判定の誤り修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の naming-review 1.0.0 を移植。コンポーネントと型の規約を追加） |
