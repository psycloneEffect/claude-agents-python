/** e2e-scenario 補助スクリプト: ユーザーストーリーから Gherkin または Playwright の骨組みを生成する。 */
import { readFileSync } from 'node:fs';
import { CliError, oneOf, readText, runCli } from '../../_shared/cli.mjs';

const VERSION = '1.0.0';
const STORY_FORMATS = [
  /^As an? (?<role>.+?), I want (?:to )?(?<goal>.+?)(?:,? so that (?<benefit>.+))?$/i,
  /^(?<role>.+?)として[、,]\s*(?<goal>.+?)たい[。.]?\s*(?:なぜなら|それは)?(?<benefit>.*)$/,
];
/** 受け入れ条件自体が異常系なら、派生の異常系シナリオは作らない */
const NEGATIVE_HINT = /ない場合|エラー|失敗|不正|invalid|error|fail|without/i;

function parseStory(text) {
  const [first, ...rest] = text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (!first) throw new CliError('ストーリーが空です');
  const groups = STORY_FORMATS.map((regex) => regex.exec(first)?.groups).find(Boolean);
  if (!groups) throw new CliError("ストーリー形式を解釈できません: 「〜として、〜したい。」または 'As a ..., I want ...'");
  // 日本語は動詞の連用形で切り出しているので「たい」を補う
  const goal = /[ぁ-ん]$/.test(groups.goal) ? `${groups.goal}たい` : groups.goal;
  return {
    role: groups.role,
    goal,
    benefit: (groups.benefit ?? '').replace(/^[\s。.]+|[\s。.]+$/g, ''),
    criteria: rest.map((line) => line.replace(/^(?:[-*・]|\d+[.)])\s*/, '')),
  };
}

function buildScenarios({ role, goal, criteria }) {
  return (criteria.length > 0 ? criteria : [goal]).flatMap((criterion) => {
    const scenarios = [{
      title: criterion, tag: 'happy',
      given: [`${role}でログインしている`, 'TODO: 前提データ'],
      when: [`TODO: 「${criterion}」を満たす操作`],
      then: [criterion, 'TODO: 画面上の具体的な期待表示'],
    }];
    if (!NEGATIVE_HINT.test(criterion)) {
      scenarios.push({
        title: `${criterion}（入力不正・権限なし）`, tag: 'negative',
        given: ['TODO: 権限のないユーザー、または不正な入力値'],
        when: [`TODO: 「${criterion}」の操作を試みる`],
        then: ['エラーメッセージが表示される', 'データは変更されない'],
      });
    }
    return scenarios;
  });
}

const RENDERERS = {
  gherkin: ({ role, goal, benefit }, scenarios) => [
    '# language: ja',
    `機能: ${goal}`,
    `  ${role}として、${goal}`,
    ...(benefit ? [`  なぜなら${benefit}`] : []),
    ...scenarios.flatMap((scenario) => [
      '', `  @${scenario.tag}`, `  シナリオ: ${scenario.title}`,
      ...[['前提', scenario.given], ['もし', scenario.when], ['ならば', scenario.then]]
        .flatMap(([keyword, steps]) => steps.map((text, i) => `    ${i === 0 ? keyword : 'かつ'} ${text}`)),
    ]),
  ].join('\n'),
  // fixme にしておき、中身のないテストが成功扱いになるのを防ぐ
  playwright: ({ goal }, scenarios) => [
    "import { expect, test } from '@playwright/test';",
    '',
    `test.describe(${JSON.stringify(goal)}, () => {`,
    scenarios.map((scenario) => [
      `  test.fixme(${JSON.stringify(scenario.title)}, { tag: '@${scenario.tag}' }, async ({ page }) => {`,
      ...scenario.given.map((text) => `    // 前提: ${text}`),
      "    await page.goto('/');",
      ...scenario.when.map((text) => `    // もし: ${text}`),
      ...scenario.then.map((text) => `    // ならば: ${text}`),
      "    await expect(page.getByRole('heading')).toHaveText('TODO');",
      '  });',
    ].join('\n')).join('\n\n'),
    '});',
  ].join('\n'),
};

runCli(
  {
    description: 'ユーザーストーリーと受け入れ条件から E2E シナリオの骨組みを生成する。',
    usage: 'e2e-scenario.mjs <ストーリーファイル | -> [--format gherkin|playwright]',
    version: VERSION,
    options: { format: { type: 'string', default: 'gherkin' } },
    minPositionals: 1,
    maxPositionals: 1,
  },
  ({ values, positionals: [file] }) => {
    const render = RENDERERS[oneOf('format', values.format, Object.keys(RENDERERS))];
    const story = parseStory(file === '-' ? readFileSync(0, 'utf8') : readText(file));
    console.log(render(story, buildScenarios(story)));
  },
);
