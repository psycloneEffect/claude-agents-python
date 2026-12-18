---
name: e2e-scenario
description: ユーザーストーリーと受け入れ条件から E2E テストシナリオ（Gherkin / Playwright）を作成する。「E2E シナリオ作って」「/e2e-scenario」で使用。
metadata:
  version: "1.0.0"
---

# e2e-scenario

## 概要
ユーザーストーリー（「〜として、〜したい。なぜなら〜」/ "As a ..., I want ..., so that ..."）と受け入れ条件から、正常系・異常系の E2E シナリオを生成する。構造化と網羅はスクリプト、具体的な画面操作・テストデータは Claude が補う。

## 使うタイミング
- 新機能の受け入れテスト設計、Playwright / Cypress 実装前のシナリオ整理
- `/e2e-scenario <ストーリーファイル or 本文>`

## 手順
1. ストーリーを以下の形式のテキストに整える（不足があればユーザーに確認）。
   ```text
   ログイン済みユーザーとして、注文履歴を CSV で出力したい。なぜなら経費精算に使うため。
   - 期間を指定して出力できる
   - 該当データがない場合はメッセージを表示する
   ```
2. 補助スクリプトで骨組みを得る。`-` を渡すと標準入力から読む。
   ```bash
   node .claude/skills/e2e-scenario/scripts/e2e-scenario.mjs story.txt
   node .claude/skills/e2e-scenario/scripts/e2e-scenario.mjs story.txt --format playwright
   ```
3. 各ステップを具体化する（URL、操作対象の要素、テストデータ、期待表示）。
4. Playwright の実装では次を守る。
   - 要素は `getByRole` / `getByLabel` など利用者から見える手がかりで探す。CSS クラスや XPath に頼らない
   - `waitForTimeout` で待たない。自動で待つ `await expect(...)` を使う
   - テストごとにデータを用意し、実行順に依存させない

## 出力フォーマット
- `features/<機能名>.feature`（Gherkin 日本語キーワード）または `e2e/<機能名>.spec.js`（Playwright）
- 末尾に Markdown で「シナリオ一覧（正常系 n / 異常系 n）」と「未確定事項」

## 制約・注意
- 日本語ストーリーの解析は「〜として、〜したい」の定型に依存。崩れた文章は整形してから渡す。
- 生成されるステップは `TODO` を含む。Playwright の骨組みは `test.fixme` なので、具体化して `test` に変えるまで実行されない。

## バージョン管理（SemVer）
- MAJOR: 入力書式・出力構造の非互換変更
- MINOR: 出力形式の追加（`e2e-scenario.mjs` の `RENDERERS`）
- PATCH: パース不具合の修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の e2e-scenario 1.0.0 を移植。Playwright 出力を追加） |
