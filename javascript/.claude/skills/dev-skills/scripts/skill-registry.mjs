/** dev-skills 補助スクリプト: スキル群の一覧表示と整合性チェック。 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { oneOf, readText, runCli, table } from '../../_shared/cli.mjs';

const VERSION = '1.0.0';
const HUB = 'dev-skills';
const MAX_DESCRIPTION = 1024;

function loadSkill(dir) {
  const text = readText(path.join(dir, 'SKILL.md'));
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? '';
  const field = (key) => new RegExp(`^\\s*${key}:\\s*(.+)$`, 'm').exec(frontmatter)?.[1].trim().replace(/^["']|["']$/g, '') ?? '';
  const scriptsDir = path.join(dir, 'scripts');
  const scripts = existsSync(scriptsDir) ? readdirSync(scriptsDir).filter((name) => name.endsWith('.mjs')).sort() : [];
  return {
    directory: path.basename(dir),
    text,
    name: field('name'),
    description: field('description'),
    version: field('version'),
    scripts: scripts.map((name) => ({
      name, version: /^const VERSION = '([^']+)'/m.exec(readText(path.join(scriptsDir, name)))?.[1] ?? '(なし)',
    })),
  };
}

/** スキルを受け取り、問題の説明を返す。検査を増やすときはここに足す。 */
const RULES = [
  (skill) => (skill.name === skill.directory ? [] : [`name \`${skill.name}\` がディレクトリ名 \`${skill.directory}\` と不一致`]),
  (skill) => (/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skill.name) && skill.name.length <= 64 ? [] : ['name は小文字英数字とハイフン、64 文字以内にする']),
  (skill) => (skill.description ? [] : ['description がない（自動選択されなくなる）']),
  (skill) => (skill.description.length <= MAX_DESCRIPTION ? [] : [`description が ${skill.description.length} 文字（上限 ${MAX_DESCRIPTION}）`]),
  (skill) => (/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(skill.version) ? [] : [`metadata.version が SemVer ではない: ${skill.version || '(なし)'}`]),
  (skill) => skill.scripts.filter((s) => s.version !== skill.version).map((s) => `scripts/${s.name} の VERSION ${s.version} が SKILL.md の ${skill.version} と不一致`),
  (skill) => (skill.text.includes(`| ${skill.version} |`) ? [] : [`バージョン履歴に ${skill.version} の行がない`]),
  (skill) => {
    const mentioned = new Set([...skill.text.matchAll(new RegExp(`skills/${skill.directory}/scripts/([\\w-]+\\.mjs)`, 'g'))].map((m) => m[1]));
    const actual = new Set(skill.scripts.map((s) => s.name));
    return [
      ...[...mentioned].filter((name) => !actual.has(name)).map((name) => `SKILL.md が参照する scripts/${name} が存在しない`),
      ...[...actual].filter((name) => !mentioned.has(name)).map((name) => `scripts/${name} の実行方法が SKILL.md に書かれていない`),
    ];
  },
];

runCli(
  {
    description: 'スキルの一覧（list）または整合性チェック（audit）を行う。audit で問題があれば終了コード 1。',
    usage: 'skill-registry.mjs [list|audit] [--root <skills ディレクトリ>]',
    version: VERSION,
    options: { root: { type: 'string', default: fileURLToPath(new URL('../../', import.meta.url)) } },
    maxPositionals: 1,
  },
  ({ values: { root }, positionals: [command = 'list'] }) => {
    oneOf('command', command, ['list', 'audit']);
    const skills = readdirSync(root).sort().map((name) => path.join(root, name)).filter((dir) => existsSync(path.join(dir, 'SKILL.md'))).map(loadSkill);
    if (command === 'list') {
      console.log(table(['スキル', 'バージョン', 'スクリプト'], skills.map((s) => [`\`${s.name}\``, s.version, s.scripts.map((x) => x.name).join(', ') || '-'])));
      console.error(`\n合計 ${skills.length} スキル（子 ${skills.filter((s) => s.name !== HUB).length}）`);
      return 0;
    }
    const problems = skills.map((skill) => [skill.directory, RULES.flatMap((rule) => rule(skill))]).filter(([, errors]) => errors.length > 0);
    if (problems.length === 0) {
      console.log(`OK: ${skills.length} スキルすべて整合しています。`);
      return 0;
    }
    console.log(problems.map(([name, errors]) => `## ${name}\n${errors.map((error) => `- ${error}`).join('\n')}`).join('\n\n'));
    return 1;
  },
);
