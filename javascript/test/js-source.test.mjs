import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { JsSource } from '../.claude/skills/_shared/js-source.mjs';
import { project } from './helpers.mjs';

const names = (text, path = 'a.js') => new JsSource(path, text).functions.map((fn) => fn.name);

describe('JsSource', () => {
  it('関数宣言・アロー関数・メソッドを拾う', () => {
    const text = `
      export function plain(a, b) {}
      const arrow = async (x) => x;
      class Box { get size() { return 1; } async #load(id) {} static of() {} }
    `;
    assert.deepEqual(names(text), ['plain', 'arrow', 'size', '#load', 'of']);
  });

  it('文字列・テンプレート・コメント・正規表現の中は無視する', () => {
    const text = [
      "const s = 'function a() {}';",
      'const t = `function b() {} ${1}`;',
      '// function c() {}',
      '/* function d() {} */',
      'const r = /function e() {}/;',
      'function real() {}',
    ].join('\n');
    assert.deepEqual(names(text), ['real']);
  });

  it('除算と正規表現リテラルを取り違えない', () => {
    assert.deepEqual(names("const x = a / b; const y = c / d;\nconst q = s.replace(/[/'\"]/g, '');\nfunction after() {}"), ['after']);
  });

  it('制御構文をメソッドと間違えない', () => {
    assert.deepEqual(names('function f() { if (a) { b(); } while (c) { d(); } switch (e) { default: } }'), ['f']);
  });

  it('JSDoc から JavaScript の引数の型を読む', () => {
    const src = new JsSource('a.js', '/**\n * @param {number} price\n * @param {string} [note]\n */\nexport function f(price, note) {}');
    const [price, note] = src.functions[0].params;
    assert.equal(price.type, 'number');
    assert.equal(note.type, 'string');
    assert.equal(note.optional, true);
  });

  it('TypeScript の注釈を読む', () => {
    const src = new JsSource('a.ts', 'export const f = <T,>(items: Map<string, T[]>, limit = 3): T[] => [];');
    assert.deepEqual(src.functions[0].params.map((p) => p.name), ['items', 'limit']);
    assert.equal(src.functions[0].params[0].type, 'Map<string, T[]>');
  });

  it('別名の export を公開名とともに扱う', () => {
    const [fn] = new JsSource('a.js', 'function inner() {}\nexport { inner as outer };').functions;
    assert.equal(fn.exported, 'named');
    assert.equal(fn.exportedAs, 'outer');
  });

  it('BOM 付き・CRLF のファイルでも行番号がずれない', (t) => {
    const root = project(t, { 'a.js': '\uFEFF// 1\r\n// 2\r\nfunction third() {}\r\n' });
    assert.equal(JsSource.load(join(root, 'a.js')).functions[0].line, 3);
  });
});
