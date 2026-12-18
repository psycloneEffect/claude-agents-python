---
name: test-gen
description: JavaScript / TypeScript の関数・クラスに対するユニットテスト（Vitest / Jest / node:test）を生成する。「テストを書いて」「ユニットテスト生成」「/test-gen」で使用。
metadata:
  version: "1.0.0"
---

# test-gen

## 概要
対象モジュールの export された関数・クラスを解析してテストの骨組み（import・describe・ケース表・例外テストの枠）を機械生成し、期待値やモック設計は Claude が仕様を読んで埋める。

## 使うタイミング
- 新規関数・クラスのテスト作成、テストのないレガシーコードへの追加
- `/test-gen <ファイル> [--framework vitest|jest|node]`

## 手順
1. プロジェクトのテストフレームワークと配置規約を確認する（`package.json`、`vitest.config.*`、既存のテストが `src/` の隣か `tests/` か）。
2. 補助スクリプトで骨組みを生成する。フレームワークは `package.json` から自動判定する。`tests/` に置く場合は `--import-path` で import 先を指定する。
   ```bash
   node .claude/skills/test-gen/scripts/test-gen.mjs src/cart.js
   node .claude/skills/test-gen/scripts/test-gen.mjs src/cart.js --import-path '../src/cart.js'
   ```
3. 各テストを実装する。最低限の構成:
   - 正常系 1 件以上 / 境界値（`edge-case-finder` を併用）/ 異常系（例外・reject）
   - 外部 I/O（DB・HTTP・時刻・乱数）は引数で渡したフェイク、`vi.useFakeTimers()`、MSW などで置換
   - UI コンポーネントは Testing Library で、利用者から見える振る舞い（role・表示文言）を検証する
4. テストを実行する。失敗したときは、実装とテストのどちらが仕様と違うのかをユーザーに確認する。期待値を実装に合わせて書き換えない。

## 出力フォーマット
- `<module>.test.js`（TypeScript なら `.test.ts`）として配置できるテストファイル
- 末尾に「カバーしたケース一覧」と「意図的に除外したケースと理由」を Markdown で添える

## 制約・注意
- 骨組みの `TODO('...')` は呼ばれると例外を投げる。**埋め忘れたテストが成功扱いになることはない。**
- export が 1 つでもあれば export されたものだけ、なければ最上位の関数・クラスすべてを対象にする。
- React コンポーネントも関数として骨組みが出る。Testing Library の形に書き直す。
- CommonJS のファイルにも `import` 文を出力する。Jest を CommonJS で使っている場合は `require` に直す。
- 実装の現状の挙動をそのまま期待値にしない（バグを仕様として固定してしまうため）。

## バージョン管理（SemVer）
- MAJOR: 生成ファイル構成・テスト命名規則の非互換変更
- MINOR: フレームワーク追加（`test-gen.mjs` の `FRAMEWORKS` に 1 件足す）
- PATCH: 生成コードの不具合修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の test-gen 1.0.0 を Vitest / Jest / node:test 用に移植） |
