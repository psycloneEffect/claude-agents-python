# claude-agents-js

JavaScript / TypeScript個人開発向けの、Claude Code用サブエージェントとスキルの定義集です。実装・テスト・レビュー・ドキュメントといった役割を7体のサブエージェントに分担させ、人間はOrchestrator（指揮役）として判断だけに専念できるようにします。

[claude-agents-python](../../README.md) をJavaScript / TypeScript用に作り直したものです。役割ごとの設計意図や運用サイクルは [SETUP.md](./SETUP.md) を参照してください。このREADMEは導入手順に絞っています。

---

## 前提条件

| 項目 | 内容 |
| --- | --- |
| Claude Code | インストール済みであること（デスクトップアプリのCodeタブ、またはCLI） |
| 認証 | Claude サブスクリプション、または `ANTHROPIC_API_KEY` |
| Node.js | 22以上（スキルの補助スクリプトが使います。追加パッケージは不要） |
| 対象プロジェクト | JavaScriptまたはTypeScript。`git` 管理下だとレビュー系が本領を発揮します |

サブエージェントを並列で回すとトークン消費がまとまって増えます。常用するならサブスクリプション認証のほうがコストは読みやすくなります。

---

## インストール

### 手順1. 定義ファイルを配置する

対象プロジェクトの `.claude/` に、エージェントとスキルをコピーします。

```bash
cd /path/to/your-project
mkdir -p .claude/agents .claude/skills
cp /path/to/claude-agents-js/.claude/agents/*.md .claude/agents/
cp -r /path/to/claude-agents-js/.claude/skills/. .claude/skills/
```

`skills/_shared/` は全スキルの補助スクリプトが使う共通処理です。スキルを選んでコピーする場合も、必ず一緒に置いてください。

権限設定もひな形があります。**既に `.claude/settings.json` がある場合は上書きせず、`permissions` の中身を手で足してください。**

```bash
cp -n /path/to/claude-agents-js/.claude/settings.json .claude/settings.json
```

<details>
<summary>全プロジェクトで使う（個人用の <code>~/.claude</code> に置く）場合</summary>

同名のファイルがある場合はプロジェクト側が優先されます。スキルの手順は、プロジェクトルートからの相対パス `node .claude/skills/...` で書かれているため、コピー後に置き換えが必要です。

```bash
mkdir -p ~/.claude/agents ~/.claude/skills
cp /path/to/claude-agents-js/.claude/agents/*.md ~/.claude/agents/
cp -r /path/to/claude-agents-js/.claude/skills/. ~/.claude/skills/
perl -pi -e 's#node \.claude/skills/#node ~/.claude/skills/#g' ~/.claude/skills/*/SKILL.md
```

確認なしで実行させたい場合は、`~/.claude/settings.json` の `permissions.allow` に `"Bash(node ~/.claude/skills/*)"` を加えます。

claude-agents-pythonとはエージェント名・スキル名が同じです。両方を `~/.claude` に置くと、後からコピーした方で上書きされます。両方使うなら、プロジェクトごとに配置してください。

</details>

### 手順2. CLAUDE.md を置く

プロジェクトルートに配置します。**このファイルは（組み込みの Explore と Plan を除く）全サブエージェントに読み込まれるため、共通規約はここに一元化します。** 既に `CLAUDE.md` がある場合は、必要な節だけ書き写してください。

```bash
cp -n /path/to/claude-agents-js/CLAUDE.md.template ./CLAUDE.md
```

コピーしたら中身を自分の環境に合わせて編集してください（後述の「環境に合わせる」を参照）。

### 手順3. Claude Code を再起動する

**`agents` や `skills` のディレクトリを新規に作った場合、再起動が必須です。** 起動時に存在しなかったディレクトリは監視対象に入らず、そのセッションでは認識されません。

### 手順4. 動作確認

補助スクリプトが動くことを確かめます。

```bash
node .claude/skills/dev-skills/scripts/skill-registry.mjs audit
```

次に、プロジェクトディレクトリで Claude Code を起動し、入力欄に `@` を打ちます。補完候補に `agent-librarian`、`agent-implementer` などが並べば認識されています。実際に1体呼んで確かめます。

```
@agent-test-runner テストを回して結果を教えて
```

---

## 環境に合わせる

以下は実環境に合わせてください。ここがズレていると、エージェントが存在しないコマンドを叩こうとします。

### 1. `package.json` の `scripts`

エージェントは `npx` ではなくnpmスクリプトを通してツールを呼びます。対象プロジェクトにない場合は足してください（下は **ESLint + Prettier + tsc + Vitest** の例。各ツールのインストールと設定は別途必要です）。

```json
{
  "scripts": {
    "lint": "eslint .",
    "format": "prettier --write .",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "test:coverage": "vitest run --coverage"
  }
}
```

| 前提 | 使っていなければ差し替える |
| --- | --- |
| ESLint + Prettier | Biome（`biome check .` / `biome format --write .`） |
| Vitest | Jest（`jest`）、`node --test` |
| `tsc --noEmit` | `vue-tsc --noEmit`、`astro check` など |

スクリプト名を揃えておけば、中身のツールを替えてもエージェント側の変更は不要です。

`.claude/` に入る補助スクリプトが自分のプロジェクトのLintや整形の対象にならないよう、ESLintの `ignores` と `.prettierignore` に `.claude/` を加えておきます。

### 2. `CLAUDE.md`

Node.jsの下限、モジュール形式、JavaScriptかTypeScriptか、ディレクトリ構成を実態に合わせます。

### 3. npm以外のパッケージマネージャー

pnpm / yarn / bunを使う場合は、`CLAUDE.md` のコマンドと `.claude/settings.json` の `npm ...` の規則を書き換えます。エージェントはロックファイルを見てコマンドを選びますが、権限の規則は自動では変わりません。

### 任意の調整

- **`.claude/skills/code-review/checklist.md`** — §4と§5にチーム固有の規約を書き足す。レビューの質に最も効きます
- **`.claude/skills/deploy-checklist/incidents.md`** — 過去の障害を書いておくと、デプロイ前の確認項目に入る（書式は同スキルの `SKILL.md`）
- **各エージェントの `model:`** — コストを抑えたい場合は下げる（次項）

---

## 同梱の権限設定

`.claude/settings.json` の内容です。

| 扱い | 対象 |
| --- | --- |
| 確認なしで実行 | テスト、Lint、整形、型チェックのnpmスクリプト、スキルの補助スクリプト |
| 毎回確認 | パッケージの追加・削除・更新、`npx` |
| 禁止 | `.env` などの実ファイルの読み取り、グローバルインストール、`npm publish` |

`"Bash(node:*)"` を `ask` に加えないでください。`ask` は `allow` より先に評価されるため、スキルの実行が毎回確認になります。

`env-check` スキルは `.env` を読みますが、スクリプトが出力するのはキー名だけで、値は出しません。

---

## モデルとコストの設定

| エージェント | モデル | effort | 理由 |
| --- | --- | --- | --- |
| `debugger` / `reviewer` | sonnet | high | 判断の質が成果を左右する |
| `implementer` / `test-author` / `librarian` | sonnet | medium | 手順が明確 |
| `documenter` | sonnet | low | コードから事実を書き写す |
| `test-runner` | haiku | 既定 | 出力を要約するだけ |

`debugger` と `reviewer` の質を上げたい場合は、その2つの `model:` を `opus` に変えます。

一括で変えたい場合は `~/.claude/settings.json` に置きます。

```json
{
  "env": {
    "CLAUDE_CODE_SUBAGENT_MODEL": "sonnet",
    "CLAUDE_CODE_SUBAGENT_MODEL_FORCE": "1"
  }
}
```

`FORCE` を立てると各定義の `model:` 指定は無視され、すべて上書きされます。定義側の指定を活かしたい場合は `FORCE` を外してください。

---

## 基本の使い方

### エージェント

`@` で明示的に指名するのがOrchestratorの基本動作です。エージェント名を自然言語で言うだけだと、委譲するかどうかはClaudeの判断に委ねられ、指揮権が曖昧になります。

```
@agent-implementer 承認した方針で実装して
@agent-reviewer 今回の変更をレビューして
```

独立した作業は並列化できます。

```
認証・DB・API の3モジュールを、それぞれ別のサブエージェントで並列に調査して
```

一連の流れは [SETUP.md](./SETUP.md) の「1サイクルの回し方」にまとめてあります。

### スキル

`/スキル名` で直接呼べます。迷ったら `/dev-skills` に頼むと、合うスキルを選ぶか、複数を順に実行します。

```
/code-review src/cart.js
/dev-skills PR 出す前に一通りチェックして
```

| 分類 | スキル |
| --- | --- |
| レビュー | `code-review` `security-check` `perf-review` `naming-review` |
| テスト | `test-gen` `edge-case-finder` `e2e-scenario` |
| ドキュメント | `doc-gen` `readme-update` `changelog-writer` `api-doc` |
| リファクタリング | `refactor` `type-strengthen` `sql-optimize` |
| デプロイ・運用 | `deploy-checklist` `rollback-guide` `env-check` |
| 管理 | `commit-msg` `pr-description` `task-breakdown` |
| 親（ハブ） | `dev-skills` |

補助スクリプトは単体でも動きます。`--help` で使い方が出ます。

```bash
node .claude/skills/code-review/scripts/review.mjs src
```

コードの解析は依存なしの軽量スキャナで行っており、完全な構文解析ではありません。誤検知と見逃しがある前提で、最終判断はClaudeがコードを読んで行います。

---

## トラブルシューティング

**エージェントが `@` 補完に出てこない**
`agents` ディレクトリを新規作成した直後です。Claude Code を再起動してください。ファイルの配置先と、フロントマターの `---` が正しく閉じているかも確認します。

**スキルが `Cannot find module` で失敗する**
`Cannot find module '.../_shared/cli.mjs'` なら、`skills/_shared/` がコピーされていません。スクリプト自体が見つからない場合は、プロジェクトルート以外で起動しているか、`~/.claude` に置いたのにパスを置き換えていません。

**スキルの実行が毎回確認になる**
`.claude/settings.json` の `allow` に `Bash(node .claude/skills/*)` があるか、`ask` に `node` 全体の規則がないかを確認してください。

**意図したエージェントに委譲されない**
`description` が委譲判断の材料です。「いつ使うか」を具体的に書き、積極的に使ってほしいものには「〜のときに積極的に使う」といった表現を入れます。確実に指名したい場合は `@` を使ってください。

**テスト実行が終わらない**
`scripts.test` が監視モードになっています。Vitestなら `vitest run`、Jestなら `--watch` なしにしてください。

**サブエージェントが禁止したはずのファイルを触った**
「テストを触らない」といった指示はプロンプトによる約束であり、100%の保証ではありません。確実に止めたい場合は [SETUP.md](./SETUP.md) の「制約を機械的に強制したい場合」を参照してください。まずはフックなしで運用し、実際に越境が起きた役割にだけ足すのが現実的です。

**トークン消費が想定より多い**
サブエージェントの報告はメインの会話に返るため、詳細な報告を返すエージェントを大量に並列実行すると、節約したはずの文脈を結局消費します。並列は独立した調査に限り、同時実行は数体に抑えてください。

**サブエージェントが前提を知らない**
サブエージェントは会話履歴を引き継がず、まっさらな文脈から始まります。必要な前提は依頼文に明示するか、恒久的なものは `CLAUDE.md` に書いてください。

---

## 知見を蓄積させる

`reviewer` と `librarian` には `memory: project` を設定してあります。`.claude/agent-memory/<エージェント名>/` に知見が溜まり、会話をまたいで参照されます。gitにコミットすれば、マシンを変えても引き継がれます。

```bash
git add .claude/agent-memory
```

作業の区切りで明示的に促すと定着が早くなります。

```
@agent-reviewer 今回分かったプロジェクト固有のパターンをメモリに残して
```

---

## アンインストール

プロジェクトに置いた場合の例です。自分で追加したエージェントやスキルは残ります。

```bash
rm .claude/agents/{librarian,implementer,test-author,test-runner,debugger,reviewer,documenter}.md
rm -r .claude/skills/{_shared,dev-skills,code-review,security-check,perf-review,naming-review,test-gen,edge-case-finder,e2e-scenario,doc-gen,readme-update,changelog-writer,api-doc,refactor,type-strengthen,sql-optimize,deploy-checklist,rollback-guide,env-check,commit-msg,pr-description,task-breakdown}
```

`checklist.md` や `incidents.md` に書き足した内容も消えます。`.claude/settings.json`、`CLAUDE.md`、`.claude/agent-memory/` は必要に応じて別途削除してください。

---

## ファイル構成

```
claude-agents-js/
├── README.md              このファイル（導入手順）
├── SETUP.md               設計意図と運用サイクル
├── CLAUDE.md.template     プロジェクト規約のひな形
├── package.json           このリポジトリ自体のテスト用（コピー不要）
├── test/                  補助スクリプトのテスト（コピー不要）
└── .claude/
    ├── settings.json      権限設定のひな形
    ├── agents/
    │   ├── librarian.md       ライブラリ選定・API調査（コードは書かない）
    │   ├── implementer.md     実装（テストは触らない）
    │   ├── test-author.md     テスト作成（実装は触らない）
    │   ├── test-runner.md     テスト実行と要約（読み取り専用）
    │   ├── debugger.md        原因究明と最小修正
    │   ├── reviewer.md        コードレビュー（読み取り専用）
    │   └── documenter.md      JSDoc / README / CHANGELOG
    └── skills/
        ├── _shared/           補助スクリプトの共通処理
        └── <スキル名>/        SKILL.md と scripts/（21個）
```

## この定義集を変更するとき

```bash
npm test               # 補助スクリプトのテスト
npm run audit:skills   # 版数・参照・説明文の整合性
```
