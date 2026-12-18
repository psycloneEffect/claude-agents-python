/** env-check 補助スクリプト: 環境変数の定義・使用・環境間差分を検査する。値は出力しない。 */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { CliError, JS_EXTENSIONS, collectFiles, displayPath, readText, runCli, table } from '../../_shared/cli.mjs';
import { JsSource } from '../../_shared/js-source.mjs';

const VERSION = '1.0.0';
/** 実行環境やビルドツールが用意するため、宣言がなくてよいキー */
const PROVIDED = new Set([
  'NODE_ENV', 'PATH', 'HOME', 'PORT', 'CI', 'TZ', 'LANG', 'PWD', 'USER',
  'MODE', 'DEV', 'PROD', 'SSR', 'BASE_URL',
]);
const USAGE_PATTERNS = [
  /\b(?:process|import\.meta|Bun)\.env\.([A-Za-z_]\w*)/g,
  /\b(?:process|import\.meta|Bun)\.env\[\s*["'`]([A-Za-z_]\w*)["'`]\s*\]/g,
  /\bDeno\.env\.get\(\s*["'`]([A-Za-z_]\w*)/g,
];
const UNSAFE_VALUE = /localhost|127\.0\.0\.1|changeme|example|dummy|^x{3,}$|^todo$/i;
/** ビルド時にクライアントのバンドルへ埋め込まれる接頭辞 */
const PUBLIC_PREFIX = /^(?:NEXT_PUBLIC_|VITE_|REACT_APP_|EXPO_PUBLIC_|NUXT_PUBLIC_|GATSBY_|PUBLIC_)/;
const UNUSED = '未使用の可能性（example にあり参照なし）';

/** KEY → 値。値は危険値の判定だけに使い、所見には含めない。 */
function parseEnvFile(file) {
  const entries = new Map();
  for (const line of readText(file).split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*)$/.exec(line);
    if (m) entries.set(m[1], m[2].split(' #')[0].trim().replace(/^(["'])(.*)\1$/, '$2'));
  }
  return { name: path.basename(file), entries };
}

function scanUsages(repo) {
  const usages = new Map();
  const add = (key, file, line) => usages.set(key, [...(usages.get(key) ?? []), `${displayPath(file)}:${line}`]);
  for (const file of collectFiles(repo, [...JS_EXTENSIONS, '.vue', '.svelte', '.astro'])) {
    const src = JsSource.load(file);
    for (const regex of USAGE_PATTERNS) for (const m of src.matches(regex)) add(m[1], file, src.lineAt(m.index));
    // const { A, B: alias = 'x' } = process.env
    for (const m of src.matches(/\{([^{}]*)\}\s*=\s*(?:process|import\.meta|Bun)\.env\b(?!\s*[.[])/g)) {
      for (const item of m[1].split(',')) {
        const key = /^\s*([A-Za-z_]\w*)/.exec(item)?.[1];
        if (key) add(key, file, src.lineAt(m.index));
      }
    }
  }
  return usages;
}

const CHECKS = [
  ({ example, targets }) => targets.flatMap((target) => {
    // dotenv / Vite / Next.js は .env を土台に .env.<mode> を重ねるため、.env にあれば定義済みとみなす
    const base = target.name === '.env' ? null : targets.find((t) => t.name === '.env');
    return [...example.entries.keys()]
      .filter((key) => !target.entries.has(key) && !base?.entries.has(key))
      .map((key) => ['定義漏れ（example にあり環境にない）', key, target.name]);
  }),
  ({ example, usages }) => [...usages]
    .filter(([key]) => !example.entries.has(key) && !PROVIDED.has(key))
    .map(([key, places]) => ['未宣言の使用（コードで参照、example にない）', key, places.slice(0, 3).join(', ')]),
  ({ example, usages }) => [...example.entries.keys()].filter((key) => !usages.has(key)).map((key) => [UNUSED, key, example.name]),
  ({ targets }) => targets.filter((target) => /prod/i.test(target.name)).flatMap((target) =>
    [...target.entries]
      .filter(([key, value]) => value === '' || UNSAFE_VALUE.test(value) || (/DEBUG|VERBOSE/i.test(key) && /^(?:true|1|yes|on|\*)$/i.test(value)))
      .map(([key]) => ['本番の危険値の疑い', key, target.name])),
  ({ example, targets, usages }) => [...new Set([...example.entries.keys(), ...targets.flatMap((t) => [...t.entries.keys()]), ...usages.keys()])]
    .filter((key) => PUBLIC_PREFIX.test(key) && /SECRET|PASSWORD|PRIVATE|CREDENTIAL|SERVICE_ROLE/i.test(key))
    .map((key) => ['秘密情報がクライアントへ公開される疑い（公開用の接頭辞）', key, (usages.get(key) ?? ['定義のみ']).slice(0, 3).join(', ')]),
];

runCli(
  {
    description: '.env.example・各 .env*・コード中の参照を突き合わせる。未使用以外の所見があれば終了コード 1。値は出力しない。',
    usage: 'env-check.mjs [--repo .] [--example .env.example] [--env .env.production ...]',
    version: VERSION,
    options: {
      repo: { type: 'string', default: '.' },
      example: { type: 'string', default: '.env.example' },
      env: { type: 'string', multiple: true, default: [] },
    },
  },
  ({ values }) => {
    const examplePath = path.join(values.repo, values.example);
    if (!existsSync(examplePath)) throw new CliError(`${examplePath} がありません。まず定義ファイルの作成を提案してください。`);
    const names = values.env.length > 0
      ? values.env
      : readdirSync(values.repo).filter((name) => /^\.env(?:\.|$)/.test(name) && name !== values.example && !/\.(?:example|sample|template)$/.test(name)).sort();
    const context = {
      example: parseEnvFile(examplePath),
      targets: names.map((name) => parseEnvFile(path.join(values.repo, name))),
      usages: scanUsages(values.repo),
    };
    const issues = CHECKS.flatMap((check) => check(context));
    console.log(`比較対象: ${names.join(', ') || 'なし（コードとの照合のみ）'}\n`);
    console.log(issues.length > 0 ? table(['検査', 'キー', '場所'], issues.map(([check, key, place]) => [check, `\`${key}\``, place])) : '所見はありません。');
    return issues.some(([check]) => check !== UNUSED) ? 1 : 0;
  },
);
