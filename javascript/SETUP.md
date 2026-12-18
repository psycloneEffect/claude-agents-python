# JavaScript / TypeScript個人開発向け サブエージェント構成

人間がOrchestratorに徹し、実作業を7体のサブエージェントに委譲するための定義一式です。導入手順は [README.md](./README.md) にあります。ここでは設計意図と運用の仕方を説明します。

## 7体の役割とモデル配分

| エージェント | 役割 | 書込権限 | 使うスキル | モデル (effort) |
| --- | --- | --- | --- | --- |
| `librarian` | ライブラリ選定・API調査・バージョン互換 | メモリのみ | — | sonnet (medium) |
| `implementer` | 実装 | テスト以外 | `refactor` | sonnet (medium) |
| `test-author` | テスト作成 | テストファイルのみ | `test-gen` `edge-case-finder` `e2e-scenario` | sonnet (medium) |
| `test-runner` | テスト実行と失敗の要約 | なし | — | haiku |
| `debugger` | 原因究明と最小修正 | あり | — | sonnet (high) |
| `reviewer` | 読み取り専用レビュー | メモリのみ | `code-review` `security-check` `perf-review` `naming-review` | sonnet (high) |
| `documenter` | JSDoc / README / CHANGELOG | ドキュメント | `doc-gen` `readme-update` `changelog-writer` `api-doc` | sonnet (low) |

配分には意図があります。**判断の質が成果を左右する役割（debugger, reviewer）はeffortを高く、手順が明確な役割（implementer, test-author）は中程度に、出力を要約するだけの役割（test-runner）はhaiku** にしています。メインセッションはOpusで走らせ、あなたはそこで指揮に専念する想定です。モデルの変え方はREADMEの「モデルとコストの設定」を参照してください。

## 権限の分離が設計の中心

この構成の要は、役割分担そのものより **書き込み権限の非対称性** にあります。

- `implementer` はテストを触れない → テストを書き換えて通す事故が起きない
- `test-author` は実装を触れない → テストを実装に迎合させる事故が起きない
- `reviewer` と `test-runner` は `disallowedTools: Write, Edit` で読み取り専用 → 指摘と修正が混ざらない

単一のエージェントに全部やらせると、これらは静かに混線します。分けることで、判断が必要な場面が必ずあなたのところに上がってきます。それがOrchestratorでいるということです。

最初の2つはプロンプトによる約束で、最後の1つはツールの制限です。強さが違う点に注意してください。

### テストファイルの範囲

JavaScriptではテストを実装の隣に置くことが多いため、ディレクトリだけでは区別できません。この定義集では次をテストファイルとして扱います。

- `tests/` `test/` `__tests__/` `e2e/` の配下
- `*.test.*` と `*.spec.*`

## 1サイクルの回し方

```
1. あなた: 何を作るかを決める（ここは委譲しない）
   ↓ 必要なら
2. @agent-librarian このユースケースに合うHTTPクライアントを比較して。標準の fetch で足りるかも見て
   ↓ あなたが採用を決定
3. Plan mode（Shift+Tab）で方針を固める
   ↓ あなたが計画を承認
4. @agent-implementer 承認した方針で実装して
   ↓
5. @agent-test-author 追加された機能のテストを書いて
   ↓
6. @agent-test-runner テストを回して
   ↓ 失敗したら
7. @agent-debugger この失敗を直して → 6に戻る
   ↓ 通ったら
8. @agent-reviewer 今回の変更をレビューして
   ↓ あなたが指摘の採否を決定
9. @agent-documenter JSDocとREADMEを更新して
   ↓
10. /commit-msg → あなたがコミット
```

依存パッケージの追加は、2で決めてからあなたが `npm install` を承認します。`implementer` には勝手に追加しないよう指示してあります。

## エージェントとスキルの使い分け

| | エージェント | スキル |
| --- | --- | --- |
| 何か | 独立した文脈で働く担当者 | 手順書と補助スクリプト |
| 呼び方 | `@agent-reviewer` | `/code-review` |
| 向く場面 | 出力が長い、書き込み権限を絞りたい、並列にしたい | 今の会話のまま、決まった手順で片付けたい |

エージェントの `skills:` に書いたスキルは、そのエージェントの起動時に読み込まれます。たとえば `reviewer` は4つのレビュー用スキルの手順を最初から持っています。

機械的に判定できるもの（空の `catch`、`var`、ループ内のDB呼び出しなど）はスクリプトが拾い、文脈が要る判断はClaudeが行います。スクリプトの結果は手がかりであって結論ではありません。

## 蓄積させる

育てる場所は3つあります。

| 場所 | 書くもの | 書く人 |
| --- | --- | --- |
| `.claude/agent-memory/` | レビューの傾向、ライブラリの採否と理由 | `reviewer` と `librarian` |
| `skills/code-review/checklist.md` | 繰り返し指摘した内容を規約にしたもの | あなた（Claudeが提案） |
| `skills/deploy-checklist/incidents.md` | 過去の障害と確認すべきこと | あなた（Claudeが提案） |

## 制約を機械的に強制したい場合

「テストを触らない」といった指示は、100%の保証ではありません。確実に止めたい場合は、`PreToolUse` フックで対象パスへの書き込みを終了コード2でブロックします。

`.claude/hooks/deny-tests.mjs`:

```js
import { readFileSync } from 'node:fs';
import { relative } from 'node:path';

const { cwd, tool_input: input } = JSON.parse(readFileSync(0, 'utf8'));
const path = relative(cwd, input.file_path ?? '').replaceAll('\\', '/');

if (/(^|\/)(tests?|__tests__|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(path)) {
  console.error(`テストファイルは編集できません: ${path}`);
  process.exit(2);
}
```

`implementer.md` のフロントマターに足す内容:

```yaml
hooks:
  PreToolUse:
    - matcher: "Edit|Write"
      hooks:
        - type: command
          command: node "$CLAUDE_PROJECT_DIR/.claude/hooks/deny-tests.mjs"
```

`Edit` と `Write` だけを止めるので、Bash経由の書き込みは防げません。まずはフックなしで運用し、実際に越境が起きた役割にだけ足すのが現実的です。

## 意図的に入れていないもの

- **planner** — 組み込みの Plan サブエージェントとPlan modeで足ります。方針決定はあなたが握るべき部分なので、専用エージェントを作ると委譲しすぎになります
- **explorer** — 組み込みの Explore がコードベース検索を担当します。`librarian` は外部ライブラリ調査に特化させ、役割の重複を避けています
- **フレームワーク専用のエージェント** — React用、Next.js用などは分けていません。違いは `CLAUDE.md` に書けば全員に伝わります
