---
name: type-strengthen
description: TypeScript の型を強化し（any 排除・型ガード追加・strict 設定の確認）、JavaScript には JSDoc + checkJs で型検査を導入する。「型を厳しくして」「any を消して」「JS に型を付けたい」「/type-strengthen」で使用。
metadata:
  version: "1.0.0"
---

# type-strengthen

## 概要
TypeScript では `any`、`as any`、`@ts-ignore`、非 null アサーション（`!`）、戻り値型のない export 関数を検出する。JavaScript では JSDoc の型がない export 関数と、検査されない型（`{*}` など）を検出する。あわせて `tsconfig.json` / `jsconfig.json` の strict 系オプションを監査する。置き換え先の型は Claude が実装と利用箇所から設計する。

## 使うタイミング
- 型安全性の底上げ、`strict` や `checkJs` の有効化の準備、ランタイムエラーの予防
- `/type-strengthen [パス]`

## 手順
1. 補助スクリプトで弱い型の箇所と設定の監査結果を得る。
   ```bash
   node .claude/skills/type-strengthen/scripts/type-strengthen.mjs src
   ```
2. 各箇所の置き換え方針を決める。
   - 外部入力（API レスポンス・`JSON.parse`）: `unknown` + 型ガード、またはスキーマ検証（Zod 等）
   - 汎用関数: ジェネリクス（JavaScript では `@template`）
   - 状態の分岐: 判別可能なユニオン + 網羅性チェック（`never`）
   - リテラルの型を保ったまま検査: `satisfies`
3. 変更後に `tsc --noEmit` を実行し、新たな型エラーがないことを確認する（ユーザー環境で実行できない場合は依頼する）。
4. 未導入のプロジェクトでは、一括有効化ではなく段階導入の計画を提案する。

## JavaScript プロジェクトでの進め方
TypeScript へ移行しなくても型検査はできる。

1. `typescript` を devDependencies に加え、`{ "compilerOptions": { "allowJs": true, "checkJs": false, "noEmit": true, "strict": true } }` から始める
2. 重要なファイルから `// @ts-check` を付け、JSDoc で型を書く
3. 大半のファイルが通ったら `checkJs: true` にし、残りだけ `// @ts-nocheck` で除外する

## 出力フォーマット
```markdown
## 型強化レポート
### tsconfig / jsconfig 監査
### 弱い型（件数: ルール別）
### 修正案
| 場所 | Before | After | 影響範囲 |
### 段階導入計画（未有効の場合）
```

## 制約・注意
- 軽量スキャナによる検出のため漏れがある。正確な網羅には `@typescript-eslint/no-explicit-any` 等の Lint ルールを併用。
- 設定ファイルの `extends` 先は解析しない。
- `exactOptionalPropertyTypes` は既存コードへの影響が大きい。導入は最後に回すことを推奨。

## バージョン管理（SemVer）
- MAJOR: 推奨設定の変更、出力形式の非互換変更
- MINOR: ルール追加
- PATCH: 誤検知修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の type-strengthen 1.0.0 を移植。JavaScript の JSDoc 型検査に対応） |
