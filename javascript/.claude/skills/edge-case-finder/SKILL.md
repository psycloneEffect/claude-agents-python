---
name: edge-case-finder
description: JavaScript / TypeScript の関数の引数から境界値・異常系・例外パターンを列挙する。「境界値を洗い出して」「エッジケース」「/edge-case-finder」で使用。
metadata:
  version: "1.0.0"
---

# edge-case-finder

## 概要
型注釈・JSDoc・既定値から引数の型を求め、型ごとの典型的な境界値・異常値（空、ゼロ、負数、`NaN`、`undefined`、安全な整数の上限、Unicode など）を機械的に列挙する。Claude は関数の仕様・ドメイン（例: 年齢は 0〜150、在庫は非負）から固有の境界を追加する。

## 使うタイミング
- テスト設計の前段、`test-gen` と組み合わせた網羅性の向上
- `/edge-case-finder <ファイル> [関数名]`

## 手順
1. 補助スクリプトで型由来のケースを得る。関数名を省くと最上位の関数すべてが対象になる。
   ```bash
   node .claude/skills/edge-case-finder/scripts/edge-case-finder.mjs src/cart.js addItem
   ```
2. 実装を読み、以下のドメイン固有ケースを追加する。
   - 分岐条件の境界（`if (x > 10)` なら 10, 11）
   - truthy / falsy の取り違え（`if (count)` に 0、`value || fallback` に `''`）
   - 外部依存の失敗（タイムアウト、空レスポンス、HTTP 4xx / 5xx、中断）
   - 状態依存（未初期化、二重実行、並行実行、アンマウント後の完了）
3. 各ケースに「期待する振る舞い」を付ける。仕様が不明なものは「要確認」とし、推測で決めない。
4. 必要なら `it.each` 形式で出力する（`--format each`）。

## 出力フォーマット
```markdown
## <関数名>
| 引数 | 分類 | ケース | 値 | 期待する振る舞い |
### ドメイン固有ケース（Claude 追加分）
| ケース | 根拠（該当コード行） | 期待する振る舞い |
```

## 制約・注意
- 型注釈も JSDoc も既定値もない引数は「型不明」となる。実装から型を推定して補う。
- `interface` などの独自型の中身は展開しない。よく使う型は `edge-case-finder.mjs` の `PROVIDERS` に登録する。
- 列挙はあくまで候補。全組み合わせのテストは非現実的なため、リスクの高いものを優先する。

## バージョン管理（SemVer）
- MAJOR: 出力フォーマットの非互換変更
- MINOR: Provider（型対応）の追加
- PATCH: ケース値の誤り修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の edge-case-finder 1.0.0 を移植。JSDoc 型とリテラル型の選択肢に対応） |
