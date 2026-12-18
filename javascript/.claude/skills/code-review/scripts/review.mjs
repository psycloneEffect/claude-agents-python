/** code-review 補助スクリプト: JS/TS を静的に調べ、機械的に判定できる所見を Markdown で出力する。 */
import { collectFiles, displayPath, isTestFile, runCli, table } from '../../_shared/cli.mjs';
import { JsSource, SECRET_PATTERN } from '../../_shared/js-source.mjs';

const VERSION = '1.0.0';
const MAX_FUNCTION_LINES = 50;
const MAX_NESTING = 4;
const SEVERITIES = ['High', 'Medium', 'Low'];

/** コード上の正規表現の一致位置を所見にするルール。 */
const onCode = (regex, message) => (src) => [...src.code.matchAll(regex)].map((m) => ({ at: m.index, message }));

function longFunctions(src) {
  if (isTestFile(src.path)) return []; // describe のコールバックは長くて当然
  return src.functions
    .map((fn) => ({ fn, lines: fn.endLine - fn.line + 1 }))
    .filter(({ lines }) => lines > MAX_FUNCTION_LINES)
    .map(({ fn, lines }) => ({
      at: fn.start,
      message: `関数 \`${fn.name ?? '(無名)'}\` が ${lines} 行（上限 ${MAX_FUNCTION_LINES}）。分割を検討`,
    }));
}

function deepNesting(src) {
  const scopes = new Set([...src.functions, ...src.classes].map((node) => node.bodyStart));
  const found = [];
  const stack = [];
  for (const { index } of src.code.matchAll(/\{/g)) {
    while (stack.length > 0 && stack.at(-1).end < index) stack.pop();
    const outer = stack.at(-1)?.depth ?? 0;
    const head = src.code.slice(Math.max(0, index - 40), index);
    const isControl = /(?:\)|\b(?:else|try|finally|do|catch))\s*$/.test(head);
    const depth = scopes.has(index) ? 0 : outer + (isControl ? 1 : 0);
    if (isControl && depth === MAX_NESTING + 1) {
      found.push({ at: index, message: `ネストが ${depth} 段（上限 ${MAX_NESTING}）。早期 return を検討` });
    }
    stack.push({ end: src.closeOf(index), depth });
  }
  return found;
}

function emptyCatches(src) {
  const found = [];
  for (const m of src.code.matchAll(/\bcatch\s*(?:\([^()]*\)\s*)?\{/g)) {
    const open = m.index + m[0].length - 1;
    // 理由をコメントで書いてある空 catch は意図的とみなす
    if (src.text.slice(open + 1, src.closeOf(open)).trim() === '') {
      found.push({ at: m.index, message: '空の catch で例外を握りつぶしている。処理するか、理由をコメントで残す' });
    }
  }
  for (const m of src.code.matchAll(/\.catch\s*\(\s*\([^()]*\)\s*=>\s*\{\s*\}\s*\)/g)) {
    if (!src.text.slice(m.index, m.index + m[0].length).includes('/*')) {
      found.push({ at: m.index + 1, message: 'Promise の失敗を空の .catch() で握りつぶしている' });
    }
  }
  return found;
}

function looseEquality(src) {
  return [...src.code.matchAll(/(?<![=!<>])[=!]=(?!=)/g)]
    .filter((m) => {
      const right = src.code.slice(m.index + 2, m.index + 14);
      const left = src.code.slice(Math.max(0, m.index - 12), m.index);
      return !/^\s*null\b/.test(right) && !/\bnull\s*$/.test(left); // == null は慣用句
    })
    .map((m) => ({ at: m.index, message: `\`${m[0]}\` は暗黙の型変換を伴う。\`${m[0]}=\` を使う` }));
}

function nestedLoops(src) {
  return src.loops.flatMap((outer) => {
    const inner = src.loops.find((loop) => loop.start >= outer.bodyStart && loop.start < outer.bodyEnd);
    return inner ? [{ at: inner.start, message: '多重ループ。Map / Set による O(n) 化を検討' }] : [];
  });
}

const RULES = [
  { id: 'CR001', category: '可読性', severity: 'Medium', check: longFunctions },
  { id: 'CR002', category: '可読性', severity: 'Low', check: deepNesting },
  {
    id: 'CR003', category: 'セキュリティ', severity: 'High',
    check: (src) => [...src.matches(SECRET_PATTERN)].map((m) => ({
      at: m.index, message: '秘密情報のハードコードの疑い。環境変数か Secret Manager へ',
    })),
  },
  { id: 'CR004', category: 'パフォーマンス', severity: 'Low', check: nestedLoops },
  { id: 'CR005', category: '正しさ', severity: 'Medium', check: emptyCatches },
  { id: 'CR006', category: '正しさ', severity: 'Low', check: looseEquality },
  {
    id: 'CR007', category: '可読性', severity: 'Low',
    check: onCode(/(?<![.\w$])var\s+[\w$[{]/g, '`var` は関数スコープで巻き上げられる。const / let を使う'),
  },
  {
    id: 'CR008', category: '正しさ', severity: 'Medium',
    check: onCode(/(?<=\.)forEach\s*\(\s*async\b/g, 'forEach は async コールバックを待たない。for...of か Promise.all へ'),
  },
  {
    id: 'CR009', category: '可読性', severity: 'Medium',
    check: onCode(/(?<![.\w$])debugger\b(?=\s*(?:;|\n|$))/g, 'debugger 文が残っている'),
  },
];

runCli(
  {
    description: 'JS/TS の可読性・正しさ・セキュリティ・パフォーマンスの所見を出力する。High があれば終了コード 1。',
    usage: 'review.mjs [パス ...]',
    version: VERSION,
    maxPositionals: Infinity,
  },
  ({ positionals }) => {
    const files = (positionals.length > 0 ? positionals : ['.']).flatMap((target) => collectFiles(target));
    const findings = files.flatMap((file) => {
      const src = JsSource.load(file);
      return RULES.flatMap((rule) => rule.check(src).map((f) => ({ ...rule, ...f, file, line: src.lineAt(f.at) })));
    });
    if (findings.length === 0) {
      console.log('機械的に検出された所見はありません。');
      return 0;
    }
    findings.sort((a, b) =>
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.file.localeCompare(b.file) || a.line - b.line);
    console.log(table(
      ['重大度', '観点', '場所', 'ルール', '内容'],
      findings.map((f) => [f.severity, f.category, `${displayPath(f.file)}:${f.line}`, f.id, f.message]),
    ));
    return findings.some((f) => f.severity === 'High') ? 1 : 0;
  },
);
