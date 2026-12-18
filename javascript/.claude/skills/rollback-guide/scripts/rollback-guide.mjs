/** rollback-guide 補助スクリプト: デプロイ方式を検出してロールバック手順書の骨組みを作る。コマンドは実行しない。 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { CliError, FENCE, readJsonIfExists, runCli } from '../../_shared/cli.mjs';

const VERSION = '1.0.0';

const step = (title, command = null, note = null) => ({ title, command, note });
const hasAny = (...names) => ({ repo }) => names.some((name) => existsSync(path.join(repo, name)));
const hasDep = (name) => ({ deps }) => name in deps;

/** 優先順位順。最初に検出されたものを採用する。 */
const DEPLOYMENTS = [
  {
    label: 'Kubernetes',
    detect: hasAny('k8s', 'kubernetes', 'helm', 'charts', 'kustomization.yaml'),
    steps: (to) => [
      step('リビジョン履歴を確認', 'kubectl rollout history deployment/<deployment> -n <namespace>'),
      step('直前のリビジョンへ戻す', 'kubectl rollout undo deployment/<deployment> -n <namespace>', `特定リビジョンへは --to-revision=<rev>。Helm 管理なら helm rollback <release> <rev>（戻し先: ${to}）`),
      step('ロールアウト完了を待つ', 'kubectl rollout status deployment/<deployment> -n <namespace> --timeout=5m'),
      step('稼働イメージを確認', "kubectl get deployment/<deployment> -n <namespace> -o jsonpath='{.spec.template.spec.containers[*].image}'", 'GitOps（Argo CD 等）運用の場合、クラスタ直接変更は同期で巻き戻される。Git 側を revert する'),
    ],
  },
  {
    label: 'Cloudflare Workers',
    detect: hasAny('wrangler.toml', 'wrangler.json', 'wrangler.jsonc'),
    steps: (to) => [
      step('デプロイ履歴を確認', 'npx wrangler deployments list'),
      step('戻し先のバージョンへ戻す', 'npx wrangler rollback <version-id>', `戻し先: ${to}。D1・KV・Durable Objects のデータは戻らない`),
    ],
  },
  {
    label: 'Vercel',
    detect: hasAny('vercel.json', '.vercel'),
    steps: (to) => [
      step('戻し先のデプロイメントを確認', 'npx vercel list <project>'),
      step('本番を戻し先へ切り替え', 'npx vercel rollback <deployment-url>', `戻し先: ${to}。切り戻し後は新しい push が自動では本番に反映されなくなる場合がある。プロジェクト設定を確認する`),
    ],
  },
  {
    label: 'Netlify',
    detect: hasAny('netlify.toml', '.netlify'),
    steps: (to) => [
      step('戻し先のデプロイを公開', null, `管理画面の Deploys で戻し先（${to}）を開き、Publish deploy を選ぶ`),
      step('自動公開を止める', null, '修正が済むまで次の push で上書きされないよう、自動公開をロックする'),
    ],
  },
  {
    label: 'Docker Compose',
    detect: ({ repo }) => readdirSync(repo).some((name) => /^(?:docker-)?compose[^/]*\.ya?ml$/.test(name)),
    steps: (to) => [
      step('戻し先イメージタグを指定', `export IMAGE_TAG=${to}`, 'compose ファイルがタグを変数参照している前提'),
      step('イメージ取得', 'docker compose pull'),
      step('再作成して起動', 'docker compose up -d --no-build'),
      step('状態確認', 'docker compose ps && docker compose logs --tail=100'),
    ],
  },
  {
    label: 'npm パッケージ',
    detect: ({ pkg }) => !!pkg && !pkg.private && !!(pkg.main || pkg.exports || pkg.bin),
    steps: (to, { pkg }) => [
      step('latest タグを戻し先へ付け替え', `npm dist-tag add ${pkg.name}@${to} latest`, '公開済みの版は書き換えられない。unpublish は利用者を壊すため原則使わない'),
      step('問題の版を非推奨にする', `npm deprecate ${pkg.name}@<問題のバージョン> "<理由と代替バージョン>"`),
      step('修正版を公開', null, '既に問題の版を固定した利用者のため、パッチ版を新しく公開する'),
    ],
  },
  {
    label: 'Git タグ + サーバー',
    detect: hasAny('.git'),
    steps: (to) => [
      step('戻し先タグを確認', `git fetch --tags && git rev-parse ${to}`),
      step('戻し先をデプロイ', `<デプロイコマンド> --ref ${to}`, 'CI/CD のデプロイジョブを戻し先タグで再実行するのが望ましい（手作業なら戻し先のロックファイルで npm ci からやり直す）'),
      step('恒久対応', 'git revert <問題のコミット>', 'main を revert して次回デプロイで再発しないようにする'),
    ],
  },
];

const MIGRATIONS = [
  {
    label: 'Prisma',
    detect: hasAny('prisma/migrations'),
    steps: [step('前方修正（ロールフォワード）を検討', null, 'Prisma Migrate は自動のダウンマイグレーションを持たない。逆 SQL を用意して適用する。失敗したマイグレーションの履歴は `npx prisma migrate resolve --rolled-back <migration>` で整合させる')],
  },
  {
    label: 'Drizzle',
    detect: hasAny('drizzle.config.ts', 'drizzle.config.js', 'drizzle.config.mjs'),
    steps: [step('前方修正（ロールフォワード）を検討', null, 'drizzle-kit はダウンマイグレーションを生成しない。スキーマを戻して新しいマイグレーションを作るか、逆 SQL を用意する')],
  },
  {
    label: 'Knex',
    detect: hasAny('knexfile.js', 'knexfile.ts', 'knexfile.mjs', 'knexfile.cjs'),
    steps: [step('マイグレーション状態確認', 'npx knex migrate:status'), step('直前のバッチを戻す', 'npx knex migrate:rollback', 'バッチ単位で戻る。1 件だけなら migrate:down。down() が実装済みか事前に確認')],
  },
  {
    label: 'TypeORM',
    detect: hasDep('typeorm'),
    steps: [step('マイグレーション状態確認', 'npx typeorm migration:show -d <data-source>'), step('1 つ前へ戻す', 'npx typeorm migration:revert -d <data-source>', 'down() が実装済みか事前に確認')],
  },
  {
    label: 'Sequelize',
    detect: hasDep('sequelize'),
    steps: [step('マイグレーション状態確認', 'npx sequelize-cli db:migrate:status'), step('1 つ前へ戻す', 'npx sequelize-cli db:migrate:undo', 'down() が実装済みか事前に確認')],
  },
];

function render(to, context, deployment, migration) {
  const sections = [
    migration && ['DB の切り戻し（アプリより先か後かを差分から判断）', migration.steps],
    deployment && ['アプリケーションの切り戻し', deployment.steps(to, context)],
    ['確認', [step('主要導線のスモークテスト'), step('エラーレートが平常値に戻ったことを確認'), step('関係者へ完了連絡し、ポストモーテムを起票')]],
  ].filter(Boolean);
  const renderStep = ({ title, command, note }) => [
    `- [ ] ${title}`,
    ...(command ? [`  ${FENCE}sh`, `  ${command}`, `  ${FENCE}`] : []),
    ...(note ? [`  > ${note}`] : []),
  ];
  return [
    `# ロールバック手順書（戻し先: ${to}）`,
    '',
    `- デプロイ方式: ${deployment?.label ?? '不明（要確認）'}`,
    `- マイグレーション: ${migration?.label ?? 'なし / 不明'}`,
    '',
    '## 0. 判断基準',
    '- [ ] エラーレート / レイテンシが閾値を超えている（閾値: <記入>）',
    '- [ ] ロールフォワード（修正版デプロイ）より早く安全に戻せる',
    '- [ ] 判断者: <記入>　実行者: <記入>　連絡先: <記入>',
    ...sections.flatMap(([title, steps], i) => ['', `## ${i + 1}. ${title}`, ...steps.flatMap(renderStep)]),
  ].join('\n');
}

runCli(
  {
    description: 'デプロイ方式とマイグレーションツールを検出し、ロールバック手順書の骨組みを出力する。',
    usage: 'rollback-guide.mjs [--to <戻し先バージョン>] [--repo .]',
    version: VERSION,
    options: { to: { type: 'string', default: '<戻し先バージョン>' }, repo: { type: 'string', default: '.' } },
  },
  ({ values: { to, repo } }) => {
    if (!existsSync(repo)) throw new CliError(`パスが見つかりません: ${repo}`);
    const pkg = readJsonIfExists(path.join(repo, 'package.json'));
    const context = { repo, pkg, deps: { ...pkg?.dependencies, ...pkg?.devDependencies } };
    const firstDetected = (candidates) => candidates.find((candidate) => candidate.detect(context));
    console.log(render(to, context, firstDetected(DEPLOYMENTS), firstDetected(MIGRATIONS)));
  },
);
