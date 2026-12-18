/** readme-update 補助スクリプト: 変更ファイルから README の更新が必要なセクションを特定する。 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { git, gitRef, matchesGlob, parseNameStatus, readText, runCli, table } from '../../_shared/cli.mjs';
import { JsSource } from '../../_shared/js-source.mjs';

const VERSION = '1.0.0';

/** 変更ファイルの glob → 影響する README の見出しキーワード */
const IMPACTS = [
  {
    reason: '依存関係・Node.js / パッケージマネージャの版',
    globs: ['package.json', '.nvmrc', '.node-version', '.tool-versions', 'pnpm-workspace.yaml'],
    keywords: ['install', 'インストール', 'requirement', '必要', 'setup', 'セットアップ', '前提'],
  },
  {
    reason: '設定項目・環境変数',
    globs: ['.env.example', '.env.sample', 'config/*', 'next.config.*', 'vite.config.*', 'nuxt.config.*'],
    keywords: ['config', '設定', 'environment', '環境変数'],
  },
  {
    reason: 'CLI・公開エントリポイント',
    globs: ['bin/*', '*/bin/*', '*cli.*', '*/cli/*', '*/commands/*', 'index.*', 'src/index.*', 'packages/*/src/index.*'],
    keywords: ['usage', '使い方', 'api', 'cli', 'command', 'コマンド', '例'],
  },
  {
    reason: '開発用スクリプト・ツール設定',
    globs: ['scripts/*', 'Makefile', 'eslint.config.*', 'vitest.config.*', 'jest.config.*', 'playwright.config.*', 'turbo.json'],
    keywords: ['development', '開発', 'script', 'スクリプト', 'test', 'テスト', 'build', 'ビルド'],
  },
  {
    reason: 'コンテナ・デプロイ構成',
    globs: ['Dockerfile', 'docker-compose*.yml', 'compose*.yaml', 'compose*.yml', 'vercel.json', 'netlify.toml', 'wrangler.*'],
    keywords: ['docker', 'コンテナ', 'deploy', 'デプロイ', '起動'],
  },
];

/** 見出し一覧。コードブロック内の # はコメントなので除く。 */
function headings(text) {
  let fence = null;
  return text.split('\n').flatMap((line, i) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1][0];
    if (mark && (!fence || fence === mark)) {
      fence = fence ? null : mark;
      return [];
    }
    const title = !fence && /^#{1,6}\s+(.+)$/.exec(line)?.[1].trim();
    return title ? [{ title, line: i + 1 }] : [];
  });
}

/** README に書かれた npm スクリプトのうち、package.json に存在しないもの。 */
function missingScripts(readme, packageFile) {
  if (!existsSync(packageFile)) return [];
  const scripts = JSON.parse(readText(packageFile)).scripts ?? {};
  return [...new Set([...readme.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+run\s+([\w:.-]+)/g)].map((m) => m[1]))].filter((name) => !(name in scripts));
}

runCli(
  {
    description: '基準ブランチからの変更が影響する README のセクションを列挙する。',
    usage: 'readme-update.mjs [--base main] [--repo .] [--readme README.md]',
    version: VERSION,
    options: { base: { type: 'string', default: 'main' }, repo: { type: 'string', default: '.' }, readme: { type: 'string', default: 'README.md' } },
  },
  ({ values: { base, repo, readme } }) => {
    const changed = parseNameStatus(git(repo, 'diff', '--name-status', `${gitRef(base)}...HEAD`)).map((change) => change.path);
    const readmePath = path.join(repo, readme);
    const text = existsSync(readmePath) ? readText(readmePath) : '';
    const sections = headings(text);
    const rows = IMPACTS.flatMap(({ reason, globs, keywords }) => {
      const files = changed.filter((file) => matchesGlob(file, globs));
      if (files.length === 0) return [];
      const section = sections.find(({ title }) => keywords.some((keyword) => title.toLowerCase().includes(keyword)));
      return [[reason, files.join(', '), section ? `${section.title}（L${section.line}）` : '**該当なし → 追加を検討**']];
    });
    console.log(rows.length > 0
      ? table(['影響', '変更ファイル', 'README の該当セクション'], rows)
      : 'README に影響しそうな変更は検出されませんでした（コード本体の機能追加は Claude が別途判断）。');
    const missing = missingScripts(text, path.join(repo, 'package.json'));
    if (missing.length > 0) console.log(`\nREADME にあるが package.json にない npm スクリプト: ${missing.map((name) => `\`${name}\``).join(', ')}`);
  },
);
