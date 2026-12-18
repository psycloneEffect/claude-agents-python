/** pr-description 補助スクリプト: PR テンプレートに沿って説明文の下書きを作る。 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { git, gitRef, isTestFile, parseNameStatus, readText, runCli } from '../../_shared/cli.mjs';

const VERSION = '1.0.0';
const MAX_FILES = 30;
const TEMPLATE_PATHS = [
  '.github/pull_request_template.md',
  '.github/PULL_REQUEST_TEMPLATE.md',
  'docs/pull_request_template.md',
  'pull_request_template.md',
  '.github/PULL_REQUEST_TEMPLATE/default.md',
];
const DEFAULT_TEMPLATE = '## 概要\n\n## 変更内容\n\n## テスト\n\n## 関連 Issue\n\n## レビュー観点\n';
const STATUS = { A: '追加', M: '変更', D: '削除', R: '移動' };

function findIssues({ branch, commits }) {
  const text = [branch, ...commits].join(' ');
  return [...new Set([
    ...[...text.matchAll(/\b[A-Z][A-Z0-9]+-\d+\b/g)].map((m) => m[0]), // Jira: PROJ-123
    ...[...text.matchAll(/(?<![\w-])#\d+\b/g)].map((m) => m[0]), // GitHub: #123
  ])];
}

/** 見出しのキーワード → 本文。上から順に最初に一致したものを使う。 */
const FILLERS = [
  { keywords: ['概要', 'summary', 'description', '背景', 'why', '目的'], fill: () => 'TODO: なぜこの変更が必要か（背景・目的）を 2〜3 文で' },
  {
    keywords: ['変更', 'changes', 'what', '内容'],
    fill: (_, { commits, files }) => {
      const listed = files.slice(0, MAX_FILES).map((file) => `- ${STATUS[file.status] ?? file.status}: \`${file.path}\``);
      if (files.length > MAX_FILES) listed.push(`- ほか ${files.length - MAX_FILES} ファイル`);
      return [
        commits.map((subject) => `- ${subject}`).join('\n') || '- （コミットなし）',
        '',
        `<details><summary>変更ファイル（${files.length}）</summary>`,
        '',
        ...listed,
        '</details>',
      ].join('\n');
    },
  },
  {
    keywords: ['テスト', 'test', '動作確認', '確認方法', 'how to'],
    fill: (body, { files }) => {
      const tests = files.filter((file) => isTestFile(file.path)).map((file) => `- \`${file.path}\``);
      const checklist = body.includes('- [') ? `\n\n${body}` : ''; // テンプレートのチェックリストは残す
      return `変更・追加したテスト:\n${tests.join('\n') || '- テストファイルの変更なし（TODO: 理由または手動確認手順）'}${checklist}`;
    },
  },
  {
    keywords: ['issue', '関連', 'related', 'ticket', 'チケット'],
    fill: (_, context) => findIssues(context).map((issue) => `- ${issue}`).join('\n') || '- TODO: 関連 Issue（なければ「なし」）',
  },
];

function loadTemplate(repo) {
  const found = TEMPLATE_PATHS.map((name) => path.join(repo, name)).find((file) => existsSync(file));
  return (found ? readText(found) : DEFAULT_TEMPLATE).replace(/<!--[\s\S]*?-->/g, ''); // 記入ガイドのコメントは除く
}

function fillTemplate(template, context) {
  const [preamble, ...parts] = template.split(/^(#{1,3} .+)$/m);
  const out = preamble.trim() ? [preamble.trim()] : [];
  for (let i = 0; i < parts.length; i += 2) {
    const heading = parts[i].trim();
    const body = (parts[i + 1] ?? '').trim();
    const filler = FILLERS.find(({ keywords }) => keywords.some((keyword) => heading.toLowerCase().includes(keyword)));
    out.push(`${heading}\n\n${filler ? filler.fill(body, context) : body || 'TODO'}`);
  }
  return out.join('\n\n');
}

runCli(
  {
    description: 'PR テンプレートに沿って説明文の下書きを標準出力に書く。',
    usage: 'pr-description.mjs [--base main] [--repo .]',
    version: VERSION,
    options: { base: { type: 'string', default: 'main' }, repo: { type: 'string', default: '.' } },
  },
  ({ values: { base, repo } }) => {
    gitRef(base);
    const context = {
      branch: git(repo, 'rev-parse', '--abbrev-ref', 'HEAD').trim(),
      commits: git(repo, 'log', `${base}..HEAD`, '--no-merges', '--format=%s').split('\n').filter(Boolean),
      files: parseNameStatus(git(repo, 'diff', '--name-status', `${base}...HEAD`)),
    };
    console.log(fillTemplate(loadTemplate(repo), context));
  },
);
