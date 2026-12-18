/** edge-case-finder 補助スクリプト: 型注釈・JSDoc・既定値から、引数ごとの境界値と異常値を列挙する。 */
import { oneOf, runCli, table } from '../../_shared/cli.mjs';
import { JsSource } from '../../_shared/js-source.mjs';

const VERSION = '1.0.0';

/** 型名の判定 → [分類, ケース, JavaScript の式]。独自型（Money など）はここに追加する。 */
const PROVIDERS = [
  {
    test: /^(number|Number|int|integer|float)$/,
    cases: [
      ['境界値', 'ゼロ', '0'],
      ['境界値', '1', '1'],
      ['境界値', '負数', '-1'],
      ['境界値', '安全な整数の上限', 'Number.MAX_SAFE_INTEGER'],
      ['境界値', '安全な整数の上限超過（精度が落ちる）', 'Number.MAX_SAFE_INTEGER + 1'],
      ['特殊値', 'NaN（=== で自身と一致しない）', 'NaN'],
      ['特殊値', '無限大', 'Infinity'],
      ['特殊値', '負のゼロ', '-0'],
      ['特殊値', '丸め誤差', '0.1 + 0.2'],
      ['異常値', '数字の文字列（フォームや URL 由来）', "'1'"],
    ],
  },
  {
    test: /^(bigint|BigInt)$/,
    cases: [['境界値', 'ゼロ', '0n'], ['境界値', '負数', '-1n'], ['境界値', '64bit 超過', '2n ** 64n'], ['異常値', 'number の混入（演算で TypeError）', '1']],
  },
  {
    test: /^(string|String)$/,
    cases: [
      ['境界値', '空文字（falsy）', "''"],
      ['異常値', '空白のみ', "'   '"],
      ['特殊値', 'マルチバイト', "'日本語'"],
      ['特殊値', '絵文字（length は 8、見た目は 1 文字）', "'👨‍👩‍👧'"],
      ['特殊値', '結合文字（正規化で一致が変わる）', "'が'.normalize('NFD')"],
      ['境界値', '超長文字列', "'a'.repeat(10_000)"],
      ['異常値', '制御文字', "'a\\u0000b'"],
      ['異常値', 'オブジェクトのキーに使うと危険', "'__proto__'"],
      ['異常値', 'インジェクション文字列', '"\' OR 1=1 --"'],
    ],
  },
  { test: /^(boolean|Boolean)$/, cases: [['境界値', 'true', 'true'], ['境界値', 'false', 'false'], ['異常値', '文字列の false（truthy）', "'false'"]] },
  {
    test: /^(Array|ReadonlyArray|array|Iterable)\b|\[\]$|^(?:readonly\s*)?\[/,
    cases: [
      ['境界値', '空（reduce は初期値がないと例外）', '[]'],
      ['境界値', '要素 1 件', '[x]'],
      ['特殊値', '重複要素', '[x, x]'],
      ['特殊値', '要素に undefined', '[undefined]'],
      ['境界値', '大量要素（スプレッド引数はスタックを溢れさせる）', 'Array.from({ length: 200_000 }, () => x)'],
      ['特殊値', '凍結済み（破壊的変更の検出）', 'Object.freeze([x])'],
    ],
  },
  { test: /^(Map|Set|WeakMap|WeakSet|ReadonlyMap|ReadonlySet)\b/, cases: [['境界値', '空', 'new $1()']] },
  {
    test: /^Date$/,
    cases: [
      ['異常値', '無効な日付', 'new Date(NaN)'],
      ['境界値', 'エポック', 'new Date(0)'],
      ['境界値', '閏日', "new Date('2028-02-29T00:00:00Z')"],
      ['特殊値', 'UTC と現地で日付が変わる時刻', "new Date('2026-12-31T15:00:00Z')"],
    ],
  },
  {
    test: /^(object|Object|Record|Partial|\{)/,
    cases: [
      ['境界値', '空オブジェクト', '{}'],
      ['異常値', '必須プロパティの欠落', '{ /* 必須キーを 1 つ除く */ }'],
      ['特殊値', 'プロパティが明示的に undefined', '{ key: undefined }'],
      ['特殊値', 'プロトタイプなし', 'Object.create(null)'],
      ['特殊値', '凍結済み（破壊的変更の検出）', 'Object.freeze({ /* 正常値 */ })'],
    ],
  },
  {
    test: /=>|^(Function|function)\b/,
    cases: [['異常値', '例外を投げる', "() => { throw new Error('x'); }"], ['特殊値', 'Promise を返す', 'async () => {}'], ['特殊値', '何も返さない', '() => {}']],
  },
];

/** 最上位の | で型を分割する。 */
function splitUnion(type) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const ch of type) {
    if ('([{<'.includes(ch)) depth++;
    if (')]}'.includes(ch) || (ch === '>' && !current.endsWith('='))) depth--;
    if (ch === '|' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  return [...parts, current.trim()].filter(Boolean);
}

function casesFor(param) {
  const type = (param.rest ? 'Array' : (param.type ?? '')).replace(/^\?/, 'null | ');
  const union = splitUnion(type);
  const cases = [];
  if (param.optional || union.includes('undefined')) cases.push(['特殊値', '省略・undefined', 'undefined']);
  if (union.includes('null')) cases.push(['特殊値', 'null', 'null']);
  const literals = union.filter((t) => /^(["'`].*["'`]|-?\d[\d.]*)$/.test(t));
  cases.push(...literals.map((literal) => ['境界値', `選択肢 ${literal}`, literal]));
  if (literals.length > 0) cases.push(['異常値', '選択肢にない値', "'__unknown__'"]);
  for (const t of union.filter((u) => !literals.includes(u) && !/^(undefined|null|void)$/.test(u))) {
    const provider = PROVIDERS.find((p) => p.test.test(t));
    cases.push(...(provider
      ? provider.cases.map(([category, label, value]) => [category, label, value.replace('$1', /^\w+/.exec(t)?.[0] ?? '')])
      : [['異常値', `型 ${t}: 要手動検討`, "TODO('値')"]]));
  }
  if (type === '') cases.push(['異常値', '型不明: 実装から型を推定して検討', "TODO('値')"]);
  if (param.pattern && !param.optional) cases.push(['異常値', '引数ごと省略（分割代入で TypeError になる）', 'undefined']);
  return cases;
}

function renderEach(param, cases) {
  const rows = cases.map(([, label, value]) => `  [${JSON.stringify(label)}, ${value}],`).join('\n');
  const name = param.pattern ? 'options' : param.name;
  return `it.each([\n${rows}\n])('${name}: %s', (_label, ${name}) => {\n  // TODO: 期待する振る舞い\n});`;
}

runCli(
  {
    description: '関数の引数ごとに境界値・異常値を列挙する。--format each で it.each 形式にする。',
    usage: 'edge-case-finder.mjs <ファイル> [関数名] [--format table|each]',
    version: VERSION,
    options: { format: { type: 'string', default: 'table' } },
    minPositionals: 1,
    maxPositionals: 2,
  },
  ({ values, positionals: [file, only] }) => {
    const format = oneOf('format', values.format, ['table', 'each']);
    const named = JsSource.load(file).functions.filter((fn) => fn.name);
    const targets = only ? named.filter((fn) => fn.name === only) : named.filter((fn) => !fn.parent);
    if (targets.length === 0) {
      console.error(only ? `関数 ${only} が見つかりません。` : '対象の関数が見つかりません。');
      return 1;
    }
    for (const fn of targets) {
      console.log(`\n## ${fn.owner ? `${fn.owner}.` : ''}${fn.name}（L${fn.line}）`);
      if (fn.params.length === 0) console.log('\n引数なし。状態・外部依存に由来するケースを検討する。');
      for (const param of fn.params) {
        const cases = casesFor(param);
        console.log(`\n### 引数 \`${param.name}\`${param.type ? `: \`${param.type}\`` : ''}\n`);
        console.log(format === 'each'
          ? renderEach(param, cases)
          : table(['分類', 'ケース', '値'], cases.map(([category, label, value]) => [category, label, `\`${value}\``])));
      }
    }
    return 0;
  },
);
