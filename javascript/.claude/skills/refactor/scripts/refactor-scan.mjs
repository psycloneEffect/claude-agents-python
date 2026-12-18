/** refactor 補助スクリプト: コードの臭いを検出し、対応するリファクタリング手法を提案する。 */
import { collectFiles, displayPath, isTestFile, runCli, table } from '../../_shared/cli.mjs';
import { JsSource } from '../../_shared/js-source.mjs';

const VERSION = '1.0.0';
const LIMITS = { functionLines: 40, params: 4, classMethods: 20, classFields: 15, duplicateTokens: 40 };
const KEYWORDS = new Set(
  ('async await break case catch class const continue default delete do else export extends false finally for function if '
    + 'import in instanceof let new null of return super switch this throw true try typeof undefined var void while yield').split(' '),
);

/** 臭い → 処方。チーム独自の手法はここに追加する。 */
const CATALOG = {
  重複コード: ['Extract Function', 'Pull Up Method', 'Form Template Method'],
  長い関数: ['Extract Function', 'Replace Temp with Query', 'Decompose Conditional', 'カスタムフック / 子コンポーネントの抽出（React）'],
  長い引数リスト: ['Introduce Parameter Object（オブジェクト引数 + 分割代入）', 'Preserve Whole Object', 'Remove Flag Argument'],
  巨大なクラス: ['Extract Class', 'Extract Module（状態を持たない関数へ）', 'Replace Subclass with Delegate'],
};

const label = (src, node) => `${displayPath(src.path)}:${node.line} ${node.owner ? `${node.owner}.` : ''}${node.name ?? '(無名)'}`;

/** 変数名とリテラルの違いを無視した、本体の構造を表す文字列。プロパティ名は残す。 */
function fingerprint(src, fn) {
  const tokens = src.code.slice(fn.bodyStart, fn.bodyEnd).match(/[A-Za-z_$][\w$]*|\d[\w.]*|\.\.\.|["'`]|[^\s\w]/g) ?? [];
  if (tokens.length < LIMITS.duplicateTokens) return null;
  return tokens
    .map((token, i) => {
      if (/^\d/.test(token)) return 'N';
      if (/^[A-Za-z_$]/.test(token) && !KEYWORDS.has(token) && tokens[i - 1] !== '.') return '_';
      return token;
    })
    .join(' ');
}

function duplicates(sources) {
  const buckets = new Map();
  for (const src of sources) {
    for (const fn of src.functions) {
      const key = fingerprint(src, fn);
      if (key) buckets.set(key, [...(buckets.get(key) ?? []), { src, fn }]);
    }
  }
  const groups = [...buckets.values()].filter((group) => group.length > 1);
  const reported = new Set(groups.flat().map(({ fn }) => fn));
  return groups
    .filter(([{ fn }]) => !reported.has(fn.parent)) // 外側が重複なら内側は自明
    .map(([first, ...rest]) => ({
      kind: '重複コード',
      location: label(first.src, first.fn),
      detail: `構造が同一: ${rest.map(({ src, fn }) => label(src, fn)).join(', ')}`,
    }));
}

function smellsIn(src) {
  const smells = [];
  for (const fn of src.functions) {
    const lines = fn.endLine - fn.line + 1;
    if (lines > LIMITS.functionLines && !isTestFile(src.path)) smells.push({ kind: '長い関数', location: label(src, fn), detail: `${lines} 行` });
    if (fn.params.length > LIMITS.params) {
      smells.push({ kind: '長い引数リスト', location: label(src, fn), detail: `${fn.params.length} 個: ${fn.params.map((p) => p.name).join(', ')}` });
    }
  }
  for (const cls of src.classes) {
    const methods = src.functions.filter((fn) => fn.owner === cls.name && fn.start > cls.bodyStart && fn.start < cls.bodyEnd);
    const assigned = [...src.code.slice(cls.bodyStart, cls.bodyEnd).matchAll(/\bthis\.(#?[\w$]+)\s*=(?!=)/g)].map((m) => m[1]);
    const fields = new Set([...cls.fields, ...assigned]);
    if (methods.length > LIMITS.classMethods || fields.size > LIMITS.classFields) {
      smells.push({ kind: '巨大なクラス', location: label(src, cls), detail: `メソッド ${methods.length} / フィールド ${fields.size}` });
    }
  }
  return smells;
}

runCli(
  { description: 'コードの臭いと候補手法を出力する。', usage: 'refactor-scan.mjs [パス ...]', version: VERSION, maxPositionals: Infinity },
  ({ positionals }) => {
    const sources = (positionals.length > 0 ? positionals : ['.']).flatMap((target) => collectFiles(target)).map(JsSource.load);
    const smells = [...duplicates(sources), ...sources.flatMap(smellsIn)];
    console.log(smells.length === 0
      ? '検出された臭いはありません。'
      : table(['臭い', '場所', '詳細', '候補手法'], smells.map((s) => [s.kind, s.location, s.detail, CATALOG[s.kind].join(' / ')])));
  },
);
