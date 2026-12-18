---
name: doc-gen
description: JavaScript / TypeScript の JSDoc / TSDoc を生成する。「ドキュメントコメントを書いて」「JSDoc 追加」「/doc-gen」で使用。
metadata:
  version: "1.0.0"
---

# doc-gen

## 概要
JSDoc のない公開関数・クラス・メソッドを検出し、シグネチャから骨組みを生成する。説明文（何をするか、なぜ必要か）は Claude が実装を読んで書く。形式の統一はスクリプト、内容の正確さは Claude が担う。

## 使うタイミング
- 公開 API のドキュメント整備、ドキュメント未記載の関数の一括補完
- `/doc-gen <パス>`

## 手順
1. プロジェクトの既存スタイルを確認する（型を書くか、`@example` の有無、ESLint の `jsdoc` プラグイン設定）。既存スタイルが最優先。
2. 補助スクリプトで未記載箇所と骨組みを得る。JavaScript は型付きの JSDoc、TypeScript は型なしの TSDoc になる。
   ```bash
   node .claude/skills/doc-gen/scripts/doc-gen.mjs src
   ```
   export されていないものも含めるなら `--all`、形式を固定するなら `--style jsdoc|tsdoc` を付ける。
3. 各骨組みの `TODO` を埋める。
   - 1 行目: 何をするか（動詞で始める、実装の言い換えにしない）
   - 引数の単位・許容範囲、戻り値の意味、送出するエラー（reject を含む）、副作用
   - JavaScript の `*` 型は、実装を読んで具体的な型に置き換える
4. ファイルへ挿入し、差分をユーザーに提示する。既存のコメントは上書きしない。

## 出力フォーマット
- 挿入後のファイル差分（unified diff）
- 末尾に「追記した関数 n 件 / 仕様不明で要確認の項目」

## 制約・注意
- `@throws` は関数自身が `throw new X()` するものだけを拾う。呼び出し先から伝わる例外は Claude が補う。
- 実装と矛盾する説明を書かない。不明点は推測せず `TODO(要確認)` として残す。

## バージョン管理（SemVer）
- MAJOR: デフォルトスタイルの変更、出力形式の非互換変更
- MINOR: スタイルの追加
- PATCH: 抽出・整形の不具合修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の doc-gen 1.0.0 を移植。アロー関数・メソッド・クラスに対応） |
