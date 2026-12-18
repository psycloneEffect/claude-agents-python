/** naming-review 補助スクリプト: JS/TS の命名規則違反を検出し修正案を出す。 */
import { collectFiles, displayPath, runCli, table } from '../../_shared/cli.mjs';
import { JsSource } from '../../_shared/js-source.mjs';

const VERSION = '1.0.0';

const words = (name) =>
  name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .split(/[^A-Za-z0-9]+/).filter(Boolean).map((word) => word.toLowerCase());
const capitalize = (word) => word[0].toUpperCase() + word.slice(1);

const camelCase = {
  label: 'camelCase',
  pattern: /^[a-z][a-zA-Z0-9]*$/,
  convert: (name) => words(name).map((word, i) => (i === 0 ? word : capitalize(word))).join(''),
};
const pascalCase = {
  label: 'PascalCase',
  pattern: /^[A-Z][a-zA-Z0-9]*$/,
  convert: (name) => words(name).map(capitalize).join(''),
};
const upperSnakeCase = {
  label: 'UPPER_SNAKE_CASE',
  pattern: /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/,
  convert: (name) => words(name).join('_').toUpperCase(),
};

/** 種別 → 許容する規約。先頭が修正案に使う規約。チーム規約に合わせる場合はここを変える。 */
const POLICY = {
  関数: [camelCase],
  コンポーネント: [camelCase, pascalCase],
  変数: [camelCase],
  定数: [camelCase, upperSnakeCase],
  クラス: [pascalCase],
  型: [pascalCase],
};
/** 値がクラスやコンポーネント、スキーマになりうる初期化式。PascalCase の const を認める。 */
const PASCAL_INITIALIZER = /^(?:class\b|require\s*\(|await\s+import\s*\(|[\w$.]*(?:createContext|styled|lazy|memo|forwardRef|defineComponent|model|[sS]chema|z\.\w+)\b)/;

function symbolsOf(src) {
  const { code } = src;
  const usesJsx = /x$/.test(src.path) || /\breturn\s*\(?\s*<[A-Za-z>]/.test(code);
  const symbols = [];
  const functionNames = new Set();
  for (const fn of src.functions) {
    if (fn.name && fn.kind !== 'method') functionNames.add(fn.name);
    // オブジェクトのキーは外部仕様で決まることが多いため対象外
    if (!fn.name || fn.kind === 'property' || !/^#?[\w$]+$/.test(fn.name)) continue;
    const isComponent = fn.kind !== 'method' && (usesJsx || new RegExp(`\\bnew\\s+${fn.name.replaceAll('$', '\\$')}\\b`).test(code));
    symbols.push({ name: fn.name, kind: isComponent ? 'コンポーネント' : '関数', at: fn.start });
  }
  for (const cls of src.classes) if (cls.name) symbols.push({ name: cls.name, kind: 'クラス', at: cls.start });
  for (const m of code.matchAll(/(?<![.\w$])(const|let|var)\s+([\w$]+)\s*(?::[^=;\n]+)?(?:=\s*([^\n]*))?/g)) {
    if (functionNames.has(m[2])) continue;
    const isPascalValue = m[1] === 'const' && (usesJsx || PASCAL_INITIALIZER.test(m[3] ?? ''));
    if (isPascalValue && pascalCase.pattern.test(m[2])) continue;
    symbols.push({ name: m[2], kind: m[1] === 'const' ? '定数' : '変数', at: m.index });
  }
  if (/\.[cm]?tsx?$/.test(src.path)) {
    for (const m of code.matchAll(/(?<![.\w$])(?:interface|enum|type)\s+([\w$]+)\s*(?=[<{=]|extends\b)/g)) {
      symbols.push({ name: m[1], kind: '型', at: m.index });
    }
  }
  return symbols.sort((a, b) => a.at - b.at);
}

function violationOf({ name, kind }) {
  const bare = name.replace(/^[#_$]+|[_$]+$/g, '');
  const conventions = POLICY[kind];
  if (bare === '' || conventions.some((convention) => convention.pattern.test(bare))) return null;
  const prefix = /^[#_$]*/.exec(name)[0];
  return { expected: conventions.map((c) => c.label).join(' / '), suggestion: prefix + conventions[0].convert(bare) };
}

runCli(
  { description: '命名規則違反を検出する。違反があれば終了コード 1。', usage: 'naming-review.mjs [パス ...]', version: VERSION, maxPositionals: Infinity },
  ({ positionals }) => {
    const files = (positionals.length > 0 ? positionals : ['.']).flatMap((target) => collectFiles(target));
    const rows = files.flatMap((file) => {
      const src = JsSource.load(file);
      return symbolsOf(src).flatMap((symbol) => {
        const violation = violationOf(symbol);
        return violation
          ? [[`${displayPath(file)}:${src.lineAt(symbol.at)}`, symbol.kind, `\`${symbol.name}\``, violation.expected, `\`${violation.suggestion}\``]]
          : [];
      });
    });
    if (rows.length === 0) {
      console.log('命名規則違反は検出されませんでした。');
      return 0;
    }
    console.log(table(['場所', '種別', '名前', '期待規約', '修正案'], rows));
    return 1;
  },
);
