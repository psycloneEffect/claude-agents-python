/**
 * 全スキルの補助スクリプトが共有する CLI 基盤（引数解析・ファイル収集・git 実行・Markdown 表）。
 * Node.js 標準モジュールだけに依存する。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

export const JS_EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx'];
export const FENCE = '```';

const EXCLUDE_DIRS = new Set([
  '.git', '.claude', 'node_modules', 'vendor', 'dist', 'build', 'out', 'coverage',
  '.next', '.nuxt', '.output', '.svelte-kit', '.turbo', '.cache', '.vercel', '.wrangler',
]);

/** 利用者に見せるべき失敗。スタックトレースなしで終了コード 2 になる。 */
export class CliError extends Error {}

/**
 * 引数を解析して run を実行し、戻り値を終了コードにする。--help / --version は共通で処理する。
 *
 * @param {{ description: string, usage: string, version: string, options?: object,
 *   minPositionals?: number, maxPositionals?: number }} spec
 * @param {(args: { values: Record<string, any>, positionals: string[] }) => number | void} run
 */
export function runCli(spec, run) {
  const { description, usage, version, options = {}, minPositionals = 0, maxPositionals = 0 } = spec;
  try {
    const { values, positionals } = parseArgs({
      options: { ...options, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' } },
      allowPositionals: true,
    });
    if (values.help) {
      console.log(`${description}\n\n使い方: node ${usage}`);
      return;
    }
    if (values.version) {
      console.log(version);
      return;
    }
    if (positionals.length < minPositionals || positionals.length > maxPositionals) {
      throw new CliError(`位置引数の数が不正です。\n使い方: node ${usage}`);
    }
    // process.exit() はパイプ先への出力を途中で切ることがあるため exitCode を使う
    process.exitCode = run({ values, positionals }) ?? 0;
  } catch (error) {
    if (!(error instanceof CliError) && !String(error.code).startsWith('ERR_PARSE_ARGS')) throw error;
    console.error(error.message);
    process.exitCode = 2;
  }
}

/** 値が候補に含まれることを確認する。 */
export function oneOf(name, value, choices) {
  if (!choices.includes(value)) throw new CliError(`--${name} は ${choices.join(' | ')} のいずれか: ${value}`);
  return value;
}

/** UTF-8 テキストを読み、改行を LF にそろえる。存在しなければ CliError。 */
export function readText(file) {
  if (!existsSync(file)) throw new CliError(`ファイルが見つかりません: ${file}`);
  return readFileSync(file, 'utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
}

/** JSON を読む。ファイルがない・壊れている場合は null。 */
export function readJsonIfExists(file) {
  try {
    return JSON.parse(readText(file));
  } catch {
    return null;
  }
}

/** 生成物・依存を除き、ディレクトリ以下の全ファイルを返す。 */
export function listFiles(root) {
  if (!existsSync(root)) throw new CliError(`パスが見つかりません: ${root}`);
  const found = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!EXCLUDE_DIRS.has(entry.name)) visit(full);
      } else if (entry.isFile()) {
        found.push(full);
      }
    }
  };
  visit(root);
  return found.sort();
}

/** target がファイルならそれだけ、ディレクトリなら対象の拡張子を再帰収集する（型定義と圧縮済みは除く）。 */
export function collectFiles(target, extensions = JS_EXTENSIONS) {
  if (existsSync(target) && statSync(target).isFile()) return [target];
  return listFiles(target).filter(
    (file) => extensions.includes(path.extname(file)) && !/\.d\.[cm]?ts$|\.min\.[cm]?js$/.test(file),
  );
}

/** レポート表示用のパス（カレントからの相対・区切りは / ）。 */
export function displayPath(file) {
  return (path.relative(process.cwd(), file) || file).replaceAll('\\', '/');
}

export function isTestFile(file) {
  return /(^|\/)(tests?|__tests__|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/.test(displayPath(file));
}

/** Markdown の表を作る。セル内の | と改行はエスケープする。 */
export function table(headers, rows) {
  const cell = (value) => String(value).replaceAll('|', '\\|').replace(/\s*\n\s*/g, ' ');
  return [headers, headers.map(() => '---'), ...rows.map((row) => row.map(cell))]
    .map((row) => `| ${row.join(' | ')} |`)
    .join('\n');
}

/** git を実行して標準出力を返す。失敗は CliError。 */
export function git(repo, ...args) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    throw new CliError(`git の実行に失敗: ${(error.stderr || error.message).trim()}`);
  }
}

/** git に渡す ref。オプションとして解釈される値を拒否する。 */
export function gitRef(ref) {
  if (!ref || ref.startsWith('-')) throw new CliError(`不正な git ref: ${ref}`);
  return ref;
}

/** `git diff --name-status` の出力を { status, path } の配列にする（リネームは変更後のパス）。 */
export function parseNameStatus(output) {
  return output
    .split('\n')
    .map((line) => line.split('\t'))
    .filter((parts) => parts.length >= 2)
    .map((parts) => ({ status: parts[0][0], path: parts.at(-1).trim() }));
}

/** glob のいずれかがパス全体かファイル名に一致するか。* は / も含む任意の文字列に一致する。 */
export function matchesGlob(file, globs) {
  const name = file.split('/').at(-1);
  return globs.some((glob) => {
    const source = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.');
    const regex = new RegExp(`^${source}$`);
    return regex.test(file) || regex.test(name);
  });
}
