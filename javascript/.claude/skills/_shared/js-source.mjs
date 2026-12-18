/**
 * JavaScript / TypeScript / JSX の軽量スキャナ。
 *
 * Node.js には標準の構文木がないため、文字列・コメント・正規表現を空白に置き換えた
 * 「同じ長さのコード」を作り、その上で括弧の対応と宣言を調べる。依存パッケージなしで動く反面、
 * 完全なパーサではない。結果は所見の起点として扱い、結論はコードを読んで出すこと。
 */
import { readText } from './cli.mjs';

const IDENT = /[\w$]/;
const REGEX_PRECEDING_WORDS = new Set([
  'return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'instanceof',
  'await', 'yield', 'else', 'do',
]);
const NOT_METHOD_NAMES = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'with', 'function', 'return', 'await', 'typeof', 'super',
]);
const ITERATION_METHODS =
  'forEach|map|filter|reduce|reduceRight|some|every|flatMap|find|findIndex|findLast';

/**
 * 秘密情報らしい名前への文字列リテラルの代入。空白や日本語を含む値（画面の文言など）は除く。
 * JsSource#matches と組み合わせて使う。
 */
export const SECRET_PATTERN =
  /["']?[\w$-]*(?:password|passwd|secret|api_?key|token)["']?\s*[:=]\s*["'`](?![^"'`]*\$\{)[!#-&(-_a-~]{6,}["'`]/gi;

/** コメントと文字列の中身を空白化する。改行と区切り文字は残すので位置がずれない。 */
function maskSource(text) {
  const out = text.split('');
  const size = text.length;
  const comments = [];
  const literals = [];
  const templates = [];
  const blank = (from, to) => {
    for (let k = from; k < Math.min(to, size); k++) {
      if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
    }
  };

  const readTemplate = (from) => {
    let k = from;
    while (k < size) {
      if (text[k] === '\\') {
        k += 2;
      } else if (text[k] === '`') {
        blank(from, k);
        literals.push({ start: templates.pop().start, end: k + 1 });
        return k + 1;
      } else if (text[k] === '$' && text[k + 1] === '{') {
        blank(from, k);
        templates.at(-1).depth = 0;
        return k + 2;
      } else {
        k++;
      }
    }
    blank(from, size);
    templates.pop();
    return size;
  };

  const startsRegex = (at) => {
    let k = at - 1;
    while (k >= 0 && /\s/.test(out[k])) k--;
    if (k < 0) return true;
    if (IDENT.test(out[k])) {
      const end = k + 1;
      while (k >= 0 && IDENT.test(out[k])) k--;
      return out[k] !== '.' && REGEX_PRECEDING_WORDS.has(out.slice(k + 1, end).join(''));
    }
    // ) ] } や引用符の後ろは除算。< の後ろは JSX の閉じタグ
    return !')]}"\'`<'.includes(out[k]);
  };

  const readRegex = (from) => {
    let inClass = false;
    for (let k = from + 1; k < size && text[k] !== '\n'; k++) {
      if (text[k] === '\\') k++;
      else if (text[k] === '[') inClass = true;
      else if (text[k] === ']') inClass = false;
      else if (text[k] === '/' && !inClass) return k;
    }
    return -1;
  };

  const readString = (from) => {
    for (let k = from + 1; k < size; k++) {
      if (text[k] === '\\') k += text[k + 1] === '\r' ? 2 : 1;
      else if (text[k] === '\n') return -1;
      else if (text[k] === text[from]) return k;
    }
    return -1;
  };

  let i = 0;
  if (text.startsWith('#!')) {
    i = text.indexOf('\n') < 0 ? size : text.indexOf('\n');
    blank(0, i);
  }
  while (i < size) {
    const ch = text[i];
    const pair = ch + (text[i + 1] ?? '');
    if (pair === '//' || pair === '/*') {
      const close = text.indexOf(pair === '//' ? '\n' : '*/', i + 2);
      const end = close < 0 ? size : close + (pair === '//' ? 0 : 2);
      comments.push({ start: i, end, text: text.slice(i, end) });
      blank(i, end);
      i = end;
    } else if (ch === '"' || ch === "'") {
      // 閉じていない引用符は JSX 本文のアポストロフィとみなし読み飛ばす
      const close = readString(i);
      if (close > 0) {
        blank(i + 1, close);
        literals.push({ start: i, end: close + 1 });
      }
      i = close > 0 ? close + 1 : i + 1;
    } else if (ch === '`') {
      templates.push({ start: i, depth: 0 });
      i = readTemplate(i + 1);
    } else if (ch === '/' && startsRegex(i)) {
      const close = readRegex(i);
      if (close > 0) blank(i + 1, close);
      i = close > 0 ? close + 1 : i + 1;
    } else if (ch === '}' && templates.length > 0 && templates.at(-1).depth === 0) {
      i = readTemplate(i + 1);
    } else {
      if (templates.length > 0 && ch === '{') templates.at(-1).depth++;
      if (templates.length > 0 && ch === '}') templates.at(-1).depth--;
      i++;
    }
  }
  literals.sort((a, b) => a.start - b.start);
  return { code: out.join(''), comments, literals };
}

/** 開き括弧 → 閉じ括弧の位置。対応が取れないものは Map に入らない。 */
function matchBrackets(code) {
  const pairs = new Map();
  const openers = { ')': '(', ']': '[', '}': '{' };
  const stack = [];
  let balanced = true;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === '(' || ch === '[' || ch === '{') {
      stack.push(i);
    } else if (openers[ch]) {
      let at = stack.length - 1;
      while (at >= 0 && code[stack[at]] !== openers[ch]) at--;
      if (at !== stack.length - 1 || at < 0) balanced = false;
      if (at >= 0) {
        pairs.set(stack[at], i);
        stack.length = at;
      }
    }
  }
  return { pairs, balanced: balanced && stack.length === 0 };
}

/** JSDoc コメントから型情報を取り出す。 */
function parseJsdoc(comment) {
  const body = comment.slice(3, -2).replace(/^[ \t]*\*[ \t]?/gm, '');
  const doc = { params: [], returns: null, throws: [] };
  for (const tag of body.matchAll(/@(param|arg|argument|returns?|throws|exception)\b[ \t]*/g)) {
    let at = tag.index + tag[0].length;
    let type = null;
    if (body[at] === '{') {
      const start = at;
      let depth = 0;
      do {
        if (body[at] === '{') depth++;
        if (body[at] === '}') depth--;
        at++;
      } while (depth > 0 && at < body.length);
      type = body.slice(start + 1, at - 1).replace(/\s+/g, ' ').trim();
    }
    if (/^(param|arg)/.test(tag[1])) {
      const name = /^\s*(\[?)\s*([\w$.]+)/.exec(body.slice(at));
      if (name && !name[2].includes('.')) {
        const optional = name[1] === '[' || !!type?.endsWith('=');
        doc.params.push({ name: name[2], type: type?.replace(/=$/, '') ?? null, optional });
      }
    } else if (tag[1].startsWith('return')) {
      doc.returns = type;
    } else if (type) {
      doc.throws.push(type);
    }
  }
  return doc;
}

function typeOfDefault(expression) {
  if (/^-?[\d.]/.test(expression)) return 'number';
  if (/^["'`]/.test(expression)) return 'string';
  if (/^(true|false)$/.test(expression)) return 'boolean';
  if (expression.startsWith('[')) return 'Array';
  if (expression.startsWith('{')) return 'object';
  return null;
}

/**
 * @typedef {object} ParamInfo
 * @property {string} name 引数名。分割代入ならパターンの文字列
 * @property {string | null} type 型注釈 → JSDoc → 既定値 の順に求めた型
 * @property {boolean} optional
 * @property {boolean} rest
 * @property {boolean} pattern 分割代入か
 *
 * @typedef {object} FunctionInfo
 * @property {string | null} name
 * @property {'function' | 'arrow' | 'method' | 'property'} kind
 * @property {boolean} async
 * @property {ParamInfo[]} params
 * @property {string | null} returnType
 * @property {string | null} owner メソッドの場合のクラス名
 * @property {string[]} modifiers static / private など
 * @property {'named' | 'default' | null} exported
 * @property {string | null} exportedAs `export { a as b }` の b。別名がなければ name と同じ
 * @property {FunctionInfo | null} parent この関数を直接囲む関数
 * @property {boolean} hasDoc 直前に JSDoc があるか
 * @property {number} line
 * @property {number} endLine
 */

/** 1 ファイル分の解析結果。 */
export class JsSource {
  #functions;
  #classes;
  #loops;
  #exportNames;
  #lineStarts = [0];
  #pairs;

  constructor(path, text) {
    this.path = path;
    this.text = text;
    Object.assign(this, maskSource(text));
    const { pairs, balanced } = matchBrackets(this.code);
    this.#pairs = pairs;
    this.balanced = balanced;
    for (let i = 0; i < text.length; i++) if (text[i] === '\n') this.#lineStarts.push(i + 1);
  }

  /** ファイルを読み込む。括弧の対応が取れない場合は標準エラーに警告する。 */
  static load(path) {
    const source = new JsSource(path, readText(path));
    if (!source.balanced) {
      console.error(`注意 ${path}: 括弧の対応を解釈できず、一部を見逃す可能性があります`);
    }
    return source;
  }

  lineAt(offset) {
    let low = 0;
    let high = this.#lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (this.#lineStarts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  }

  /** 元のテキストに対する一致のうち、コメント・文字列の中で始まるものを除いて返す。 */
  *matches(regex) {
    for (const match of this.text.matchAll(regex)) {
      if (this.code[match.index] === match[0][0] && /\S/.test(match[0][0])) yield match;
    }
  }

  closeOf(open) {
    return this.#pairs.get(open) ?? -1;
  }

  /** @returns {FunctionInfo[]} */
  get functions() {
    return (this.#functions ??= this.#scanFunctions());
  }

  get classes() {
    return (this.#classes ??= this.#scanClasses());
  }

  get loops() {
    return (this.#loops ??= this.#scanLoops());
  }

  /** offset を本体に含む最も内側の関数。なければ null。 */
  enclosingFunction(offset) {
    return this.functions.findLast((fn) => fn.bodyStart <= offset && offset < fn.bodyEnd) ?? null;
  }

  /** 内側の関数を空白化した、その関数自身の本体コード。 */
  ownBody(fn) {
    let body = this.code.slice(fn.bodyStart, fn.bodyEnd);
    for (const child of this.functions) {
      if (child.parent !== fn) continue;
      const from = child.start - fn.bodyStart;
      const to = child.bodyEnd - fn.bodyStart;
      body = body.slice(0, from) + body.slice(from, to).replace(/\S/g, ' ') + body.slice(to);
    }
    return body;
  }

  /** 関数が `throw new X(...)` で送出する例外名（重複なし）。 */
  thrownErrors(fn) {
    const thrown = [...this.ownBody(fn).matchAll(/\bthrow\s+new\s+([\w$.]+)/g)].map((m) => m[1]);
    return [...new Set(thrown)].sort();
  }

  returnsValue(fn) {
    return this.code[fn.bodyStart] !== '{' || /\breturn\b[ \t]*[^\s;}]/.test(this.ownBody(fn));
  }

  /** 宣言の直前にある JSDoc。なければ null。 */
  jsdocBefore(declStart) {
    for (let i = this.comments.length - 1; i >= 0; i--) {
      const comment = this.comments[i];
      if (comment.end > declStart) continue;
      const between = this.code.slice(comment.end, declStart).trim();
      if (between !== '' && !between.startsWith('@')) return null;
      if (comment.text.startsWith('/**')) return parseJsdoc(comment.text);
    }
    return null;
  }

  #skipSpace(at) {
    while (at < this.code.length && /\s/.test(this.code[at])) at++;
    return at;
  }

  #previous(at) {
    while (at >= 0 && /\s/.test(this.code[at])) at--;
    return at;
  }

  /** `<` から対応する `>` の次の位置。型引数でなければ -1。 */
  #skipGenerics(at) {
    let depth = 0;
    for (let k = at; k < this.code.length; k++) {
      const ch = this.code[k];
      if (ch === '<') {
        depth++;
      } else if (ch === '>' && this.code[k - 1] !== '=') {
        if (--depth === 0) return k + 1;
      } else if ('([{'.includes(ch)) {
        k = this.closeOf(k);
        if (k < 0) return -1;
      } else if (';)]}'.includes(ch)) {
        return -1;
      }
    }
    return -1;
  }

  /** 型注釈の終わり（アロー関数なら =>、関数なら本体の { の位置）。 */
  #typeEnd(at, arrow) {
    const { code } = this;
    let expectOperand = true;
    let k = at;
    while (k < code.length) {
      const ch = code[k];
      if (/\s/.test(ch)) {
        k++;
      } else if (ch === '=') {
        if (code[k + 1] !== '>' || arrow) return k;
        k += 2;
        expectOperand = true;
      } else if (';,)]}'.includes(ch)) {
        return k;
      } else if ('([{'.includes(ch)) {
        if (ch === '{' && !expectOperand) return k;
        if (this.closeOf(k) < 0) return k;
        k = this.closeOf(k) + 1;
        expectOperand = false;
      } else if (ch === '<') {
        const next = this.#skipGenerics(k);
        if (next < 0) return k;
        k = next;
        expectOperand = false;
      } else if ('"\'`'.includes(ch)) {
        k = code.indexOf(ch, k + 1) + 1 || code.length;
        expectOperand = false;
      } else if (IDENT.test(ch)) {
        const start = k;
        while (k < code.length && IDENT.test(code[k])) k++;
        const word = code.slice(start, k);
        if (!expectOperand && word !== 'is' && word !== 'extends') return start;
        expectOperand = /^(is|extends|keyof|typeof|asserts|infer|readonly|unique|new)$/.test(word);
      } else {
        k++;
        expectOperand = true; // | & ? : . など
      }
    }
    return k;
  }

  /** 波括弧のない式・文の終わり。 */
  #expressionEnd(at) {
    const { code } = this;
    let ternaries = 0;
    let k = at;
    while (k < code.length) {
      const ch = code[k];
      if ('([{'.includes(ch)) {
        if (this.closeOf(k) < 0) return k;
        k = this.closeOf(k) + 1;
      } else if (')]},;'.includes(ch) || (ch === ':' && ternaries === 0)) {
        return k;
      } else if (ch === '?' || ch === ':') {
        const operator = code[k + 1] === '?' || (code[k + 1] === '.' && !/\d/.test(code[k + 2]));
        if (ch === ':') ternaries--;
        else if (!operator) ternaries++;
        k += operator ? 2 : 1;
      } else if (ch === '\n') {
        const next = this.#skipSpace(k);
        const continues =
          '.?:&|+-*/%=<>'.includes(code[next] ?? ' ') ||
          '=(,+-*/%&|?:<>!'.includes(code[this.#previous(k)] ?? ' ');
        if (next >= code.length || !continues) return k;
        k = next;
      } else {
        k++;
      }
    }
    return k;
  }

  /** 最上位のカンマで分割した [開始, 終了] の一覧。 */
  #splitByComma(from, to) {
    const parts = [];
    let start = from;
    for (let k = from; k < to; k++) {
      const ch = this.code[k];
      if ('([{'.includes(ch)) {
        k = this.closeOf(k) < 0 ? to : this.closeOf(k);
      } else if (ch === '<' && IDENT.test(this.code[k - 1] ?? '')) {
        const next = this.#skipGenerics(k);
        if (next > 0 && next <= to) k = next - 1;
      } else if (ch === ',') {
        parts.push([start, k]);
        start = k + 1;
      }
    }
    parts.push([start, to]);
    return parts.filter(([a, b]) => this.code.slice(a, b).trim() !== '');
  }

  /** 引数の先頭にあるデコレータとアクセス修飾子を読み飛ばす。 */
  #skipParamModifiers(from, to) {
    const modifier = /^(?:@[\w$.]+|(?:public|private|protected|readonly|override)\s+(?=[\w$]))/;
    let at = this.#skipSpace(from);
    for (let m = modifier.exec(this.code.slice(at, to)); m; m = modifier.exec(this.code.slice(at, to))) {
      at += m[0].length;
      if (m[0][0] === '@' && this.code[at] === '(') at = this.closeOf(at) + 1;
      at = this.#skipSpace(at);
    }
    return at;
  }

  #parseParams(open, close, doc) {
    const params = [];
    for (const [from, to] of this.#splitByComma(open + 1, close)) {
      let at = this.#skipParamModifiers(from, to);
      const rest = this.code.startsWith('...', at);
      if (rest) at = this.#skipSpace(at + 3);
      const pattern = this.code[at] === '{' || this.code[at] === '[';
      let nameEnd = at;
      if (pattern) nameEnd = this.closeOf(at) + 1;
      else while (nameEnd < to && IDENT.test(this.code[nameEnd])) nameEnd++;
      const name = this.text.slice(at, nameEnd).replace(/\s+/g, ' ');
      if (name === 'this' || name === '') continue;

      let k = this.#skipSpace(nameEnd);
      let optional = this.code[k] === '?';
      if (optional) k = this.#skipSpace(k + 1);
      let type = null;
      if (this.code[k] === ':') {
        const end = Math.min(this.#typeEnd(k + 1, false), to);
        type = this.text.slice(k + 1, end).replace(/\s+/g, ' ').trim();
        k = end;
      }
      const hasDefault = this.code[k] === '=';
      const byPosition = pattern ? doc?.params[params.length] : undefined;
      const fromDoc = doc?.params.find((p) => p.name === name) ?? byPosition;
      const fromDefault = hasDefault ? typeOfDefault(this.text.slice(k + 1, to).trim()) : null;
      type ??= fromDoc?.type ?? fromDefault;
      optional ||= hasDefault || !!fromDoc?.optional;
      params.push({ name, type, optional, rest, pattern });
    }
    return params;
  }

  #exportOf(name, declStart) {
    const head = this.code.slice(Math.max(0, declStart - 40), declStart);
    const inline = /\bexport\s+(default\s+)?(?:abstract\s+)?$/.exec(head);
    if (inline) {
      const exported = inline[1] ? 'default' : 'named';
      return { exported, exportedAs: name, declStart: declStart - inline[0].length };
    }
    this.#exportNames ??= this.#scanExportNames();
    const entry = this.#exportNames.get(name);
    return { exported: entry?.kind ?? null, exportedAs: entry?.as ?? name, declStart };
  }

  /** ローカル名 → { 公開方法, 公開名 } */
  #scanExportNames() {
    const names = new Map();
    const lists = /\b(?:export|module\.exports\s*=)\s*\{([^{}]*)\}(?!\s*from)/g;
    for (const m of this.code.matchAll(lists)) {
      for (const item of m[1].split(',')) {
        const entry = /^\s*([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(item);
        if (!entry) continue;
        const [, local, alias = local] = entry;
        names.set(local, { kind: alias === 'default' ? 'default' : 'named', as: alias });
      }
    }
    for (const m of this.code.matchAll(/\b(?:module\.)?exports\.([\w$]+)\s*=(?!=)/g)) {
      names.set(m[1], { kind: 'named', as: m[1] });
    }
    const defaults = /(?:\bexport\s+default|\bmodule\.exports\s*=)\s+([\w$]+)\s*(?:;|\n|$)/g;
    for (const m of this.code.matchAll(defaults)) names.set(m[1], { kind: 'default', as: m[1] });
    return names;
  }

  /** 無名の関数式・アロー関数の名前を、代入先から求める。 */
  #bindingOf(start) {
    const from = Math.max(0, start - 300);
    const before = this.code.slice(from, start);
    const wrapper = String.raw`(?:(?:React\.)?(?:memo|forwardRef|useCallback)\s*(?:<[^;\n]*>)?\(\s*)?`;
    const patterns = [
      [new RegExp(String.raw`\b(?:const|let|var)\s+([\w$]+)\s*(?::[^;\n]*)?=\s*${wrapper}$`), null],
      [/(?:\b(?:module\.)?exports\.|\bthis\.)?([\w$#]+)\s*=\s*$/, null],
      [/[{,]\s*([\w$]+)\s*:\s*$/, 'property'],
    ];
    for (const [regex, kind] of patterns) {
      const m = regex.exec(before);
      if (m) return { name: m[1], declStart: from + m.index, kind };
    }
    return { name: null, declStart: start, kind: null };
  }

  #scanClasses() {
    const { code } = this;
    const classes = [];
    for (const m of code.matchAll(/(?<![.\w$])class(?:\s+([\w$]+)|(?=\s*\{))/g)) {
      const name = m[1] === 'extends' ? null : (m[1] ?? null);
      let k = m.index + 'class'.length;
      while (k < code.length && code[k] !== '{') {
        if (code[k] === '(') k = this.closeOf(k) < 0 ? code.length : this.closeOf(k) + 1;
        else if (code[k] === '<') k = Math.max(this.#skipGenerics(k), k + 1);
        else if (';)='.includes(code[k])) break;
        else k++;
      }
      if (code[k] !== '{' || this.closeOf(k) < 0) continue;
      classes.push({
        name,
        start: m.index,
        ...this.#exportOf(name, m.index),
        bodyStart: k,
        bodyEnd: this.closeOf(k) + 1,
        line: this.lineAt(m.index),
        endLine: this.lineAt(this.closeOf(k)),
        fields: [],
      });
    }
    return classes;
  }

  #scanFunctions() {
    const found = new Map(); // 引数の開き括弧（括弧なしアローは引数名）の位置 → 関数
    const add = (key, fields) => {
      if (found.has(key) || fields.bodyEnd <= fields.bodyStart) return;
      const canExport = fields.kind === 'function' || fields.kind === 'arrow';
      const fn = {
        owner: null,
        modifiers: [],
        exported: null,
        parent: null,
        returnType: null,
        ...fields,
        ...(canExport ? this.#exportOf(fields.name, fields.declStart) : {}),
      };
      const doc = this.jsdocBefore(fn.declStart);
      fn.hasDoc = doc !== null;
      fn.params = fn.close === undefined
        ? [{ name: fn.single, type: doc?.params[0]?.type ?? null, optional: false, rest: false, pattern: false }]
        : this.#parseParams(key, fn.close, doc);
      fn.returnType ??= doc?.returns ?? null;
      fn.line = this.lineAt(fn.start);
      fn.endLine = this.lineAt(fn.bodyEnd - 1);
      found.set(key, fn);
    };

    this.#scanFunctionKeywords(add);
    for (const cls of this.classes) this.#scanMembers(cls, add);
    this.#scanObjectMethods(found, add);
    this.#scanArrows(found, add);

    const functions = [...found.values()].sort((a, b) => a.start - b.start);
    const enclosing = [];
    for (const fn of functions) {
      while (enclosing.length > 0 && enclosing.at(-1).bodyEnd <= fn.start) enclosing.pop();
      fn.parent = enclosing.findLast((outer) => outer.bodyStart <= fn.start) ?? null;
      enclosing.push(fn);
    }
    return functions;
  }

  /** 引数の後ろを読み、{ 本体 } が続くときだけ位置を返す（オーバーロード宣言などは null）。 */
  #blockAfter(open) {
    const close = this.closeOf(open);
    if (close < 0) return null;
    let k = this.#skipSpace(close + 1);
    let returnType = null;
    if (this.code[k] === ':') {
      const end = this.#typeEnd(k + 1, false);
      returnType = this.text.slice(k + 1, end).replace(/\s+/g, ' ').trim();
      k = end;
    }
    if (this.code[k] !== '{' || this.closeOf(k) < 0) return null;
    return { close, returnType, bodyStart: k, bodyEnd: this.closeOf(k) + 1 };
  }

  #scanFunctionKeywords(add) {
    const { code } = this;
    for (const m of code.matchAll(/(?<![.\w$])(async\s+)?function\b\s*\*?\s*([\w$]+)?\s*/g)) {
      let open = m.index + m[0].length;
      if (code[open] === '<') open = this.#skipSpace(this.#skipGenerics(open));
      const block = code[open] === '(' ? this.#blockAfter(open) : null;
      if (!block) continue;
      const binding = this.#bindingOf(m.index);
      add(open, {
        ...block,
        name: m[2] ?? binding.name,
        kind: binding.kind ?? 'function',
        async: !!m[1],
        start: m.index,
        declStart: binding.declStart,
      });
    }
  }

  #scanObjectMethods(found, add) {
    const methods = /[{,]\s*(async\s+)?(?:(?:get|set)\s+)?\*?\s*([\w$]+|"[^"\n]*"|'[^'\n]*')\s*\(/g;
    for (const m of this.code.matchAll(methods)) {
      const open = m.index + m[0].length - 1;
      if (NOT_METHOD_NAMES.has(m[2]) || found.has(open)) continue;
      const block = this.#blockAfter(open);
      const start = this.#skipSpace(m.index + 1);
      const name = this.text.slice(open - m[0].length + m[0].lastIndexOf(m[2]) + 1, open).trim();
      if (block) add(open, { ...block, name, kind: 'method', async: !!m[1], start, declStart: start });
    }
  }

  #scanArrows(found, add) {
    const { code } = this;
    const seen = new Set(); // 判定済みの => の位置
    for (let open = code.indexOf('('); open >= 0; open = code.indexOf('(', open + 1)) {
      const close = this.closeOf(open);
      if (close < 0 || found.has(open)) continue;
      let arrow = this.#skipSpace(close + 1);
      let returnType = null;
      if (code[arrow] === ':' && code[this.#previous(open - 1)] !== '?') {
        const end = this.#typeEnd(arrow + 1, true);
        returnType = this.text.slice(arrow + 1, end).replace(/\s+/g, ' ').trim();
        arrow = end;
      }
      if (!code.startsWith('=>', arrow) || seen.has(arrow)) continue;
      seen.add(arrow);
      this.#addArrow({ key: open, start: this.#genericsStart(open), arrow, close, returnType }, add);
    }
    for (const m of code.matchAll(/(?<![.\w$])([\w$]+)\s*=>/g)) {
      const arrow = m.index + m[0].length - 2;
      if (!seen.has(arrow)) this.#addArrow({ key: m.index, start: m.index, arrow, single: m[1] }, add);
    }
  }

  /** `<T>(x) => ...` の `<` の位置。型引数がなければ引数の開き括弧。 */
  #genericsStart(open) {
    const last = this.#previous(open - 1);
    if (this.code[last] !== '>' || this.code[last - 1] === '=') return open;
    let depth = 0;
    for (let k = last; k >= 0; k--) {
      if (this.code[k] === '>' && this.code[k - 1] !== '=') depth++;
      if (this.code[k] === '<' && --depth === 0) return this.#skipGenerics(k) > 0 ? k : open;
    }
    return open;
  }

  #addArrow({ key, start, arrow, ...rest }, add) {
    const { code } = this;
    const asyncMatch = /(?<![.\w$])async\s*$/.exec(code.slice(Math.max(0, start - 30), start));
    if (asyncMatch) start -= asyncMatch[0].length;
    const bodyStart = this.#skipSpace(arrow + 2);
    const isBlock = code[bodyStart] === '{';
    if (this.#isTypePosition(start, isBlock)) return;
    const binding = this.#bindingOf(start);
    add(key, {
      ...rest,
      start,
      bodyStart,
      bodyEnd: isBlock ? this.closeOf(bodyStart) + 1 : this.#expressionEnd(bodyStart),
      async: !!asyncMatch,
      name: binding.name,
      declStart: binding.declStart,
      kind: binding.kind ?? 'arrow',
    });
  }

  /** `(x) => y` が TypeScript の関数「型」かどうか。 */
  #isTypePosition(start, isBlock) {
    if (!/\.[cm]?tsx?$/.test(this.path)) return false;
    const before = this.code.slice(Math.max(0, start - 300), start);
    if (/\btype\s+[\w$]+\s*(?:<[^;]*>)?\s*=\s*$/.test(before)) return true;
    if (/\b(?:new|extends|keyof)\s*$|(?<![|&])[|&]\s*$|[\w$]<\s*$/.test(before)) return true;
    if (isBlock || !/:\s*$/.test(before)) return false;
    if (/\b(?:const|let|var)\s+[\w$]+\s*:\s*$/.test(before)) return true;
    // `name: (x) => y` は、オブジェクトの値なら関数、引数・interface・クラスの中なら型
    let depth = 0;
    for (let k = start - 1; k >= 0; k--) {
      const ch = this.code[k];
      if (')]}'.includes(ch)) {
        depth++;
      } else if ('([{'.includes(ch) && depth-- === 0) {
        if (ch !== '{') return ch === '(';
        const head = this.code.slice(Math.max(0, k - 200), k);
        const typeBody = /\binterface\s[^{};]*$|\btype\s[^;{}]*=\s*$|:\s*$/.test(head);
        return typeBody || this.classes.some((cls) => cls.bodyStart === k);
      }
    }
    return false;
  }

  #scanMembers(cls, add) {
    const { code } = this;
    const modifier = 'public|private|protected|static|override|readonly|abstract|declare|accessor|async|get|set';
    const member = new RegExp(
      String.raw`((?:(?:${modifier})\s+(?=[\w$#[*"']))*)(\*?)\s*([\w$#]+|["'][^"']*["'])?\s*`, 'y',
    );
    const end = cls.bodyEnd - 1;
    let k = this.#skipSpace(cls.bodyStart + 1);
    while (k < end) {
      if (code[k] === ';') {
        k = this.#skipSpace(k + 1);
        continue;
      }
      if (code[k] === '@') {
        k++;
        while (IDENT.test(code[k]) || code[k] === '.') k++;
        if (code[k] === '(') k = this.closeOf(k) + 1;
        k = this.#skipSpace(k);
        continue;
      }
      member.lastIndex = k;
      const m = member.exec(code);
      let open = k + m[0].length;
      let name = m[3] ?? null;
      if (!name && code[open] === '[') {
        const close = this.closeOf(open) + 1;
        name = this.text.slice(open, close);
        open = this.#skipSpace(close);
      }
      if (name === 'static' && code[open] === '{') {
        k = this.#skipSpace(this.closeOf(open) + 1);
        continue;
      }
      if (code[open] === '?' || code[open] === '!') open = this.#skipSpace(open + 1);
      if (code[open] === '<') open = this.#skipSpace(this.#skipGenerics(open));
      const modifiers = m[1].trim().split(/\s+/).filter(Boolean);
      const block = name && code[open] === '(' ? this.#blockAfter(open) : null;
      if (block) {
        add(open, {
          ...block,
          name,
          kind: 'method',
          async: modifiers.includes('async'),
          start: k,
          declStart: k,
          owner: cls.name ?? '(無名クラス)',
          modifiers,
        });
        k = this.#skipSpace(block.bodyEnd);
      } else {
        if (name && code[open] !== '(') cls.fields.push(name);
        // セミコロンを省略したフィールドの直後のメンバーを巻き込まないよう、型と初期化子だけを読む
        let fieldEnd = code[open] === ':' ? this.#typeEnd(open + 1, false) : open;
        if ('=('.includes(code[fieldEnd])) fieldEnd = this.#expressionEnd(fieldEnd);
        k = this.#skipSpace(Math.max(fieldEnd, k + 1));
        if (')]},'.includes(code[k])) k = this.#skipSpace(k + 1);
      }
    }
  }

  #scanLoops() {
    const { code } = this;
    const loops = [];
    const push = (kind, start, bodyStart, bodyEnd) => {
      if (bodyEnd > bodyStart) loops.push({ kind, start, bodyStart, bodyEnd, line: this.lineAt(start) });
    };
    for (const m of code.matchAll(/(?<![.\w$])(for|while)\s*(?:await\s*)?\(/g)) {
      const close = this.closeOf(m.index + m[0].length - 1);
      if (close < 0) continue;
      const body = this.#skipSpace(close + 1);
      push(m[1], m.index, body, code[body] === '{' ? this.closeOf(body) + 1 : this.#expressionEnd(body));
    }
    for (const m of code.matchAll(/(?<![.\w$])do\s*\{/g)) {
      const open = m.index + m[0].length - 1;
      push('do', m.index, open, this.closeOf(open) + 1);
    }
    const byStart = new Map(this.functions.map((fn) => [fn.start, fn]));
    for (const m of code.matchAll(new RegExp(`\\.(?:${ITERATION_METHODS})\\s*\\(`, 'g'))) {
      const callback = byStart.get(this.#skipSpace(m.index + m[0].length));
      if (callback) push('iteration', m.index + 1, callback.bodyStart, callback.bodyEnd);
    }
    return loops.sort((a, b) => a.start - b.start);
  }
}
