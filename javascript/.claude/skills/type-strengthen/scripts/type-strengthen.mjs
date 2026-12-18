/** type-strengthen 補助スクリプト: TypeScript の弱い型、JavaScript の JSDoc 型不足、tsconfig の設定を監査する。 */
import { existsSync } from 'node:fs';
import { collectFiles, displayPath, isTestFile, readText, runCli, table } from '../../_shared/cli.mjs';
import { JsSource } from '../../_shared/js-source.mjs';

const VERSION = '1.0.0';
const RECOMMENDED = ['strict', 'noUncheckedIndexedAccess', 'noImplicitOverride', 'exactOptionalPropertyTypes', 'noFallthroughCasesInSwitch'];
const isTypeScript = (file) => /\.[cm]?tsx?$/.test(file);

const onCode = (regex) => (src) => [...src.code.matchAll(regex)].map((m) => m.index);
const onComments = (regex) => (src) =>
  src.comments.flatMap((comment) => [...comment.text.matchAll(regex)].map((m) => comment.start + m.index));

const TS_RULES = [
  { id: 'TS001', advice: 'unknown + 型ガード、またはジェネリクスへ', find: onCode(/:\s*any\b|<any>|\bany\[\]|\b(?:Array|Promise|Set)<any>|\bRecord<[^,<>]+,\s*any>/g) },
  { id: 'TS002', advice: '型アサーションで検査を回避している。型ガード関数（x is T）か satisfies を使う', find: onCode(/\bas\s+any\b|\bas\s+unknown\s+as\b/g) },
  { id: 'TS003', advice: '@ts-expect-error + 理由コメントに変更し、根本の型を修正', find: onComments(/@ts-(?:ignore|nocheck)/g) },
  { id: 'TS004', advice: '非 null アサーション。早期 return やオプショナルチェーンで絞り込み', find: onCode(/(?<=[\w$)\]])!(?=[.[(;,)\s])(?!\s*=)/g) },
  {
    id: 'TS005', advice: 'export 関数に戻り値型を明示（公開 I/F の意図しない変化を防ぐ）',
    find: (src) => src.functions.filter((fn) => fn.exported && !fn.returnType).map((fn) => fn.declStart),
  },
];

const JS_RULES = [
  { id: 'JS001', advice: '具体的な型か @template へ（{*} {any} {Function} {Object} は検査されない）', find: onComments(/\{\s*(?:\*|any|Function|Object)\s*\}/g) },
  {
    id: 'JS002', advice: 'export 関数に JSDoc の @param / @returns 型を付ける',
    find: (src) => src.functions
      .filter((fn) => fn.exported && (fn.params.some((p) => !p.type) || (src.returnsValue(fn) && !fn.returnType)))
      .map((fn) => fn.declStart),
  },
  { id: 'JS003', advice: '@ts-expect-error + 理由コメントに変更', find: onComments(/@ts-(?:ignore|nocheck)/g) },
];

/** コメントと末尾カンマを除いて JSONC を解析する。文字列の中は変えない。 */
function parseJsonc(file) {
  const text = readText(file);
  const src = new JsSource(file, text);
  const chars = text.split('');
  for (const { start, end } of src.comments) for (let i = start; i < end; i++) chars[i] = ' ';
  for (const m of src.code.matchAll(/,(?=\s*[}\]])/g)) chars[m.index] = ' ';
  return JSON.parse(chars.join(''));
}

function auditConfig(file, hasJavaScript) {
  if (!existsSync(file)) {
    return [`${file} が見つかりません。JavaScript だけのプロジェクトでも、checkJs を有効にした jsconfig.json / tsconfig.json で型検査できます`];
  }
  let config;
  try {
    config = parseJsonc(file);
  } catch (error) {
    return [`${file} を解析できません: ${error.message}`];
  }
  const options = config.compilerOptions ?? {};
  const messages = RECOMMENDED.filter((key) => options[key] !== true).map((key) =>
    options[key] === false
      ? `\`${key}\` が false（推奨: true）`
      : `\`${key}\` が未指定（TypeScript の版で既定値が異なるため、true の明示を推奨）`);
  if (hasJavaScript && options.checkJs !== true) messages.push('`checkJs` が有効でない（.js の JSDoc 型は検査されていない。ファイル単位なら `// @ts-check`）');
  if (config.extends) messages.push(`\`extends\`（${[config.extends].flat().join(', ')}）の内容は未確認。継承元で設定済みなら無視してよい`);
  return messages;
}

runCli(
  {
    description: 'TypeScript の弱い型、JavaScript の JSDoc 型不足、tsconfig / jsconfig の設定を監査する。',
    usage: 'type-strengthen.mjs [パス] [--tsconfig tsconfig.json]',
    version: VERSION,
    options: { tsconfig: { type: 'string' } },
    maxPositionals: 1,
  },
  ({ values, positionals: [target = '.'] }) => {
    const files = collectFiles(target).filter((file) => !isTestFile(file));
    const config = values.tsconfig ?? (!existsSync('tsconfig.json') && existsSync('jsconfig.json') ? 'jsconfig.json' : 'tsconfig.json');
    const audit = auditConfig(config, files.some((file) => !isTypeScript(file)));
    const rows = files.flatMap((file) => {
      const src = JsSource.load(file);
      const lines = src.text.split('\n');
      return (isTypeScript(file) ? TS_RULES : JS_RULES)
        .flatMap((rule) => rule.find(src).map((at) => ({ rule, line: src.lineAt(at) })))
        .sort((a, b) => a.line - b.line)
        .map(({ rule, line }) => [`${displayPath(file)}:${line}`, rule.id, `\`${lines[line - 1].trim().slice(0, 80)}\``, rule.advice]);
    });
    console.log(`## ${config} 監査\n${audit.map((message) => `- ${message}`).join('\n') || '- 問題なし'}`);
    console.log(`\n## 弱い型\n${rows.length > 0 ? table(['場所', 'ルール', 'コード', '方針'], rows) : 'なし'}`);
    console.error(`合計 ${rows.length} 件`);
  },
);
