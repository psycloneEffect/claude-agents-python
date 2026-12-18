/** task-breakdown 補助スクリプト: 分解済みタスク（JSON）を検証し、Issue 形式で出力する。 */
import { CliError, oneOf, readText, runCli } from '../../_shared/cli.mjs';

const VERSION = '1.0.0';

function toTask(raw) {
  if (raw?.id === undefined || typeof raw.title !== 'string') throw new CliError('入力 JSON が不正です: 各タスクに id と title が必要');
  const list = (key) => {
    if (raw[key] !== undefined && !Array.isArray(raw[key])) throw new CliError(`入力 JSON が不正です: ${raw.id}.${key} は配列にする`);
    return raw[key] ?? [];
  };
  const estimate = Number(raw.estimate_h ?? 0);
  if (Number.isNaN(estimate)) throw new CliError(`入力 JSON が不正です: ${raw.id}.estimate_h は数値にする`);
  return {
    id: String(raw.id), title: raw.title, estimate,
    acceptance: list('acceptance'), dependsOn: list('depends_on').map(String), labels: list('labels'), children: list('children').map(toTask),
  };
}

const walk = (task) => [task, ...task.children.flatMap(walk)];
const leavesOf = (root) => walk(root).filter((task) => task.children.length === 0);

/** 依存関係を検証し、着手順（トポロジカル順）を求める。 */
function resolveOrder(leaves) {
  const byId = new Map(leaves.map((task) => [task.id, task]));
  const unknown = leaves.flatMap((task) =>
    task.dependsOn.filter((id) => !byId.has(id)).map((id) => `${task.id}: 依存先 ${id} が存在しない（葉タスクのみ指定可）`));
  if (unknown.length > 0) return { errors: unknown, order: [] };
  const order = [];
  const done = new Set();
  let remaining = leaves;
  while (remaining.length > 0) {
    const ready = remaining.filter((task) => task.dependsOn.every((id) => done.has(id)));
    if (ready.length === 0) return { errors: [`循環依存: ${remaining.map((task) => task.id).join(', ')}`], order: [] };
    for (const task of ready) done.add(task.id);
    order.push(...ready);
    remaining = remaining.filter((task) => !done.has(task.id));
  }
  return { errors: [], order };
}

function validate(root, maxHours) {
  const ids = walk(root).map((task) => task.id);
  const duplicated = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  const errors = duplicated.length > 0 ? [`ID が重複: ${duplicated.join(', ')}`] : [];
  const leaves = leavesOf(root);
  for (const task of leaves) {
    if (task.estimate <= 0) errors.push(`${task.id}: 見積もりが未設定`);
    if (task.estimate > maxHours) errors.push(`${task.id}: 見積もり ${task.estimate}h が上限 ${maxHours}h を超過。さらに分解する`);
    if (task.acceptance.length === 0) errors.push(`${task.id}: 完了条件（acceptance）がない`);
  }
  const { errors: dependencyErrors, order } = resolveOrder(leaves);
  return { errors: [...errors, ...dependencyErrors], order };
}

function issueBody(task, root) {
  return [
    `親タスク: ${root.title}`, '', '## 完了条件', ...task.acceptance.map((item) => `- [ ] ${item}`),
    ...(task.dependsOn.length > 0 ? ['', '## 依存', ...task.dependsOn.map((id) => `- ${id}`)] : []),
    '', `見積もり: ${task.estimate}h`,
  ].join('\n');
}

const RENDERERS = {
  markdown: (root, order) => [
    `# ${root.title}`, '',
    `合計見積もり: ${order.reduce((sum, task) => sum + task.estimate, 0)}h / サブタスク ${order.length} 件`, '',
    '## 着手順', order.map((task) => task.id).join(' → '),
    ...order.flatMap((task, i) => ['', `### ${i + 1}. [${task.id}] ${task.title}${task.labels.map((label) => ` \`${label}\``).join('')}`, '', issueBody(task, root)]),
  ].join('\n'),
  // gh コマンドを出力するだけで、実行はしない
  gh: (root, order) => {
    const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
    return ['# 内容を確認してから実行してください（bash 用）', 'set -euo pipefail', ...order.map((task) =>
      `gh issue create --title ${quote(`[${task.id}] ${task.title}`)} --body ${quote(issueBody(task, root))}${task.labels.map((label) => ` --label ${quote(label)}`).join('')}`)].join('\n');
  },
};

runCli(
  {
    description: '分解済みタスクの粒度・完了条件・依存関係を検証し、Issue 形式で出力する。検証エラーは終了コード 1。',
    usage: 'task-breakdown.mjs <tasks.json> [--format markdown|gh] [--max-hours 8]',
    version: VERSION,
    options: { format: { type: 'string', default: 'markdown' }, 'max-hours': { type: 'string', default: '8' } },
    minPositionals: 1,
    maxPositionals: 1,
  },
  ({ values, positionals: [file] }) => {
    const render = RENDERERS[oneOf('format', values.format, Object.keys(RENDERERS))];
    const maxHours = Number(values['max-hours']);
    if (!(maxHours > 0)) throw new CliError(`--max-hours は正の数にする: ${values['max-hours']}`);
    let raw;
    try {
      raw = JSON.parse(readText(file));
    } catch (error) {
      throw new CliError(`入力 JSON を読めません: ${error.message}`);
    }
    const root = toTask(raw);
    const { errors, order } = validate(root, maxHours);
    if (errors.length > 0) {
      console.error(`## 検証エラー（分解をやり直してください）\n${errors.map((error) => `- ${error}`).join('\n')}`);
      return 1;
    }
    console.log(render(root, order));
    return 0;
  },
);
