---
name: perf-review
description: N+1 問題・直列 await・線形探索の繰り返し・同期 I/O など、JavaScript / TypeScript の性能劣化を指摘するレビュー。「遅い原因を見て」「/perf-review」で使用。
metadata:
  version: "1.0.0"
---

# perf-review

## 概要
典型的なパフォーマンス劣化パターンを指摘する。計測なしに断定せず、「疑い」と「計測方法」をセットで提示する。

## 使うタイミング
- レスポンス劣化の調査、データ量が増える機能のレビュー
- `/perf-review [パス]`

## 手順
1. 補助スクリプトでパターンを検出する。
   ```bash
   node .claude/skills/perf-review/scripts/perf-review.mjs <パス ...>
   ```
2. 各所見について以下を確認する。
   - ループの反復回数が入力サイズに比例するか（定数回なら優先度を下げる）
   - ORM の関連読み込み（Prisma の `include`、TypeORM の `relations`、DataLoader 等）の有無
   - 直列の `await` に順序の依存があるか（あれば並列化しない）
3. スクリプトの対象外を確認する。
   - フロントエンド: 不要な再レンダー、巨大な依存の import、画像・フォント、`useEffect` での多段取得
   - メモリ: 解除されないリスナー・タイマー、上限のないキャッシュ
4. 改善案には **期待される計算量・待ち時間の変化** と **検証方法** を付ける。
   - サーバー: `node --cpu-prof`、クエリログの件数、`EXPLAIN ANALYZE`
   - ブラウザ: DevTools の Performance、React Profiler、Lighthouse、バンドル分析
5. 推測だけで大規模な書き換えを提案しない。計測が先。

## 検出ルール
| ID | 内容 |
|---|---|
| PR001 | ループ内の DB / HTTP 呼び出し（N+1） |
| PR002 | ループ内の `includes` / `find` / `indexOf` の繰り返し |
| PR003 | `reduce` の中で `{ ...acc }` / `acc.concat()` により毎回コピー |
| PR004 | `for` ループ内の直列 `await` |
| PR005 | 多重ループ |
| PR006 | async 関数・リクエスト処理の中の同期 I/O（`readFileSync` など） |
| PR007 | `SELECT *` |

同じ行に複数当たった場合は、より具体的なルールだけを報告する。ルールは `perf-review.mjs` の `RULES` に追加する。

## 出力フォーマット
```markdown
## パフォーマンスレビュー
| 優先度 | 場所 | 問題 | 計算量・待ち時間の変化 | 改善案 | 検証方法 |
```

## 制約・注意
- PR001 は変数名（`db` / `prisma` / `userRepository` など）とメソッド名、PR002 は変数の宣言位置による推定。`Set` や文字列への検索を誤検知することがある。
- 文字列の `+=` 連結は対象外。主要な JavaScript エンジンは内部で最適化しており、通常は問題にならない。
- 実データ量が不明な場合は優先度を「要計測」とし、断定しない。

## バージョン管理（SemVer）
- MAJOR: 出力フォーマット・CLI の非互換変更
- MINOR: ルール追加・対応 ORM の追加
- PATCH: 誤検知修正

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の perf-review 1.0.0 を移植。非同期・イベントループ関連のルールを追加） |
