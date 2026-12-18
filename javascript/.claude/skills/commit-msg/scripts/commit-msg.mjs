/** commit-msg 補助スクリプト: ステージ済み変更から Conventional Commits の枠を作り、メッセージの規約を検証する。 */
import { FENCE, git, matchesGlob, parseNameStatus, runCli } from '../../_shared/cli.mjs';

const VERSION = '1.0.0';
const ALLOWED_TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert'];
const GENERIC_DIRS = new Set(['src', 'lib', 'app', 'apps', 'packages', 'internal', '.']);

const DOCS = ['*.md', '*.mdx', 'docs/*', 'LICENSE*'];
const TESTS = ['test/*', 'tests/*', '*/test/*', '*/tests/*', 'e2e/*', '*/e2e/*', '*.test.*', '*.spec.*', '*__tests__/*', '*.snap'];
const CI = ['.github/workflows/*', '.gitlab-ci.yml', '.circleci/*', 'Jenkinsfile'];
const BUILD = [
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb',
  '.npmrc', '.nvmrc', '.node-version', 'tsconfig*.json', 'vite.config.*', 'webpack.config.*', 'rollup.config.*', 'next.config.*', 'turbo.json', 'Dockerfile',
];

/** すべての変更がどれかの glob に一致したら、その種別と推定する。上から順に評価する。 */
const TYPE_RULES = [['docs', DOCS], ['test', TESTS], ['ci', CI], ['build', BUILD]];

function inferType(changes) {
  const only = TYPE_RULES.find(([, globs]) => changes.every((change) => matchesGlob(change.path, globs)));
  if (only) return only[0];
  const addsSource = changes.some((change) => change.status === 'A' && !matchesGlob(change.path, [...DOCS, ...TESTS, ...CI, ...BUILD]));
  return addsSource ? 'feat' : '<feat|fix|refactor|perf を差分から判断>';
}

/** 全ファイルが同じ領域にあるときだけスコープを返す（モノレポなら packages/<名前>）。 */
function inferScope(changes) {
  const scopes = new Set(changes.map((change) => change.path.split('/').slice(0, -1).find((part) => !GENERIC_DIRS.has(part)) ?? null));
  return scopes.size === 1 ? [...scopes][0] : null;
}

function validate(message) {
  const header = message.trim().split('\n')[0];
  const m = /^(?<type>\w+)(?:\([\w@./-]+\))?!?: (?<subject>.+)$/.exec(header);
  if (!m) return ['ヘッダーが `type(scope): subject` 形式ではありません'];
  const { type, subject } = m.groups;
  const errors = [];
  if (!ALLOWED_TYPES.includes(type)) errors.push(`type \`${type}\` は許可リスト外: ${ALLOWED_TYPES.join(', ')}`);
  if ([...header].length > 72) errors.push(`ヘッダーが ${[...header].length} 文字（推奨 72 以内）`);
  if (/[.。]$/.test(subject)) errors.push('件名末尾の句点は不要');
  if (/^[A-Z][a-z]/.test(subject)) errors.push('英語の件名は小文字で始める慣習（プロジェクト規約を優先）');
  const [, second] = message.trim().split('\n');
  if (second) errors.push('ヘッダーと本文の間に空行が必要');
  return errors;
}

runCli(
  {
    description: 'ステージ済み変更からコミットメッセージの枠を作る。--validate でメッセージを検証する。',
    usage: 'commit-msg.mjs [--repo .] [--validate "<メッセージ>"]',
    version: VERSION,
    options: { repo: { type: 'string', default: '.' }, validate: { type: 'string' } },
  },
  ({ values }) => {
    if (values.validate !== undefined) {
      const errors = validate(values.validate);
      console.log(errors.length === 0 ? 'OK' : errors.map((error) => `- ${error}`).join('\n'));
      return errors.length === 0 ? 0 : 1;
    }
    const changes = parseNameStatus(git(values.repo, 'diff', '--cached', '--name-status'));
    if (changes.length === 0) {
      console.error('ステージされた変更がありません。');
      return 1;
    }
    const scope = inferScope(changes);
    console.log(`## ステージ済み変更\n${changes.map((change) => `- ${change.status} ${change.path}`).join('\n')}`);
    console.log(`\n## テンプレート\n${FENCE}\n${inferType(changes)}${scope ? `(${scope})` : ''}: <命令形で何をしたか>\n\n<なぜ変更したか（必要な場合）>\n${FENCE}`);
    return 0;
  },
);
