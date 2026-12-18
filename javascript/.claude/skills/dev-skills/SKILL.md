---
name: dev-skills
description: JavaScript / TypeScript 開発用 20 スキルの親（ハブ）。依頼内容から適切なスキルを選び、レビュー・リリースなどの連携フローで順に呼び出す。「どのスキルを使う？」「PR 出す前に一通りチェック」「リリース準備」「/dev-skills」で使用。
metadata:
  version: "1.0.0"
---

# dev-skills

## 概要
`.claude/skills/` 配下の 20 スキルの親スキル。役割は次の 3 つで、個々の処理は各子スキルに委譲する。

1. **ルーティング**: 依頼に合う子スキルを選ぶ
2. **ワークフロー**: 複数スキルを決まった順序で連携させる
3. **ガバナンス**: 共通ルール（`code-review/checklist.md`）とバージョン管理（SemVer）の一元管理

## 使うタイミング
- どのスキルを使えばよいか分からない依頼
- 「PR 前に一通り」「リリース準備して」など、複数スキルにまたがる依頼
- スキル群の一覧・バージョン確認（`/dev-skills list`）

## スキルカタログ
| カテゴリ | スキル | 用途 | 主な入力 |
|---|---|---|---|
| コードレビュー | `code-review` | 可読性・正しさ・セキュリティ・性能の統一レビュー | パス / 差分 |
| | `security-check` | OWASP Top 10 観点のリスク洗い出し | パス |
| | `perf-review` | N+1・直列 await・線形探索・同期 I/O の指摘 | パス |
| | `naming-review` | 命名規則の統一チェック | パス |
| テスト | `test-gen` | Vitest / Jest / node:test の骨組み生成 | ファイル |
| | `e2e-scenario` | ストーリーから Gherkin / Playwright シナリオ | ストーリー |
| | `edge-case-finder` | 境界値・異常系の列挙 | ファイル・関数 |
| ドキュメント | `doc-gen` | JSDoc / TSDoc 生成 | パス |
| | `readme-update` | 差分に応じた README 更新 | base ブランチ |
| | `changelog-writer` | CHANGELOG と次バージョン案 | タグ範囲 |
| | `api-doc` | OpenAPI ドラフト生成 | パス |
| リファクタリング | `refactor` | 重複排除・関数分割・責務整理 | パス |
| | `type-strengthen` | TypeScript の型強化、JavaScript の型検査導入 | パス / tsconfig |
| | `sql-optimize` | スロークエリ改善・インデックス設計 | .sql / JS・TS |
| デプロイ・運用 | `deploy-checklist` | 本番デプロイ前チェックリスト | リポジトリ |
| | `rollback-guide` | ロールバック手順書 | 戻し先バージョン |
| | `env-check` | 環境変数の漏れ・差分・露出の検出 | .env 群 |
| コミュニケーション・管理 | `commit-msg` | Conventional Commits メッセージ | ステージ済み差分 |
| | `pr-description` | PR テンプレートに沿った説明文 | base ブランチ |
| | `task-breakdown` | タスク分解と Issue 化 | 要件 |

各スキルのバージョンは次のコマンドで確認する（本表には書かない。二重管理を避けるため）。
```bash
node .claude/skills/dev-skills/scripts/skill-registry.mjs list
```

## ルーティング規則
1. ユーザーがスキル名（`/xxx`）を指定した場合は、それを使う。本スキルは介入しない。
2. 依頼が 1 つの目的なら、カタログの「用途」で最も近い子スキルを 1 つ選び、その SKILL.md の手順に従う。
3. 依頼が複数の目的を含む、または下記ワークフローの名前・意図に一致する場合は、ワークフローを実行する。
4. 該当する子スキルがない場合は、無理に当てはめず通常どおり対応する。新スキル化の候補なら最後に一言提案する。

選んだスキルは、実行前に 1 行で宣言する（例:「`security-check` で確認します」）。

## ワークフロー
各ステップは子スキルの SKILL.md の手順に従って実行する。前のステップで **High の指摘や検証エラーが出たら、次へ進まずにユーザーへ報告して判断を仰ぐ。**

### A. PR 前チェック（「PR 出す前に一通り」）
1. プロジェクトの Lint・型検査・テスト（`package.json` の `scripts`）
2. `code-review`（`checklist.md` を適用）
3. `security-check` ※外部入力・認証・SQL・依存パッケージに触れる変更がある場合
4. `perf-review` ※ループ・DB アクセス・レンダリングに触れる変更がある場合
5. `test-gen` / `edge-case-finder` ※テストが追加されていない場合
6. `readme-update` / `doc-gen` ※公開 I/F・設定・依存が変わった場合
7. `commit-msg` → `pr-description`

### B. リリース準備（「リリース準備して」）
1. `changelog-writer`（次バージョン案を確定させる。最終決定はユーザー）
2. `env-check`
3. `deploy-checklist`（`env-check` の結果を反映）
4. `rollback-guide`（戻し先 = 現行の本番バージョン）

### C. 新機能の着手（「この機能を作りたい」）
1. `task-breakdown`
2. `e2e-scenario`（受け入れ条件からシナリオ化）
3. `api-doc` ※API を追加・変更する場合

### D. 品質改善（「技術的負債を減らしたい」）
1. `refactor`（先に特性テストの有無を確認）
2. `type-strengthen`
3. `sql-optimize` ※スロークエリがある場合
4. `naming-review`

条件付きステップ（※）を飛ばした場合は、飛ばした理由を最終報告に 1 行で書く。

## 共通ルール（全子スキルに適用）
- チーム規約は `code-review/checklist.md` が正。子スキルの指示と矛盾する場合は checklist.md を優先する。
- 補助スクリプトの結果はヒューリスティック。そのまま結論にせず、Claude がコードを読んで確認する。
- 外部への書き込み（コミット、PR / Issue 作成、デプロイ、`npm publish`、本番 DB 操作）は実行しない。コマンドや本文を提示し、実行はユーザーが行う。
- 秘密情報（`.env` の値、トークン）は会話やレポートに出さない。

## ワークフロー実行時の最終報告
```markdown
## <ワークフロー名> 結果
| ステップ | スキル | 結果 | 要対応 |
|---|---|---|---|
| 2 | code-review | High 0 / Medium 2 | 2 件 |
### 要対応の指摘（重大度順）
### スキップしたステップと理由
### 次のアクション
```

## 補助スクリプトの構成
- 実体は `scripts/*.mjs` だけに置き、SKILL.md には貼り付けない（二重管理でずれるため）。実行だけなら読む必要はない。
- 共通処理は `_shared/` にある。`cli.mjs` は引数解析・ファイル収集・git・表の出力、`js-source.mjs` は JS/TS の軽量スキャナ。スキルを 1 つだけコピーするときも `_shared/` を一緒に置く。
- Node.js 22 以上の標準機能だけで動く。依存パッケージは足さない。
- 全スクリプトが `--help` と `--version` を受け付ける。

## バージョン管理（SemVer）
**スキル単位で独立して版数を管理する。** 各スキルの `metadata.version`・バージョン履歴の表・補助スクリプトの `VERSION` は常に一致させる。

| 変更内容 | 上げる桁 |
|---|---|
| 出力フォーマット・CLI 引数・終了コード・入力書式の非互換変更 | MAJOR |
| ルール・機能の後方互換な追加 | MINOR |
| 誤検知修正・文言修正・ドキュメントの明確化 | PATCH |

本スキル（dev-skills）自体の版数:
- MAJOR: ワークフローの手順・停止条件の非互換変更、子スキルの削除・改名
- MINOR: 子スキルやワークフローの追加
- PATCH: 文言・カタログ説明の修正

変更時は対象スキルの「バージョン履歴」表に 1 行追記し、次の検査が通ることを確認する。
```bash
node .claude/skills/dev-skills/scripts/skill-registry.mjs audit
```

| Version | Date | 内容 |
|---|---|---|
| 1.0.0 | 2026-12-18 | 初版（claude-agents-python の dev-skills 1.0.0 を移植。共通処理を `_shared/` に分離） |
