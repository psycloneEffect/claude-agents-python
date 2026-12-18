import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { project, ruleIds, runSkill } from './helpers.mjs';

// 検出対象のコードは、このファイル自身がスキャナに引っかからないよう文字列で持つ。
describe('code-review', () => {
  it('問題のある書き方を検出し、High があれば終了コード 1 にする', (t) => {
    const cwd = project(t, {
      'src/bad.js': [
        "const apiKey = 'sk_live_" + "4f9a8b7c6d5e4f3a2b1c';",
        'var old = 1;',
        'if (old == 2) debugger;',
        'try { run(); } catch (e) {}',
        'items.forEach(async (item) => { await save(item); });',
      ].join('\n'),
    });
    const result = runSkill('code-review/review', ['src'], cwd);
    assert.deepEqual(ruleIds(result.stdout), ['CR003', 'CR005', 'CR006', 'CR007', 'CR008', 'CR009']);
    assert.equal(result.status, 1);
  });

  it('問題のないコードでは終了コード 0', (t) => {
    const cwd = project(t, { 'src/ok.js': 'export const add = (a, b) => a + b;\nif (add(1, 2) == null) throw new Error("x");\n' });
    const result = runSkill('code-review/review', ['src'], cwd);
    assert.deepEqual(ruleIds(result.stdout), []);
    assert.equal(result.status, 0);
  });

  it('存在しないパスは終了コード 2 で、スタックトレースを出さない', (t) => {
    const result = runSkill('code-review/review', ['missing.js'], project(t, {}));
    assert.equal(result.status, 2);
    assert.doesNotMatch(result.stderr, /\n\s+at /);
  });
});

describe('security-check', () => {
  it('シェル実行・SQL の組み立て・eval を検出する', (t) => {
    const cwd = project(t, {
      'app.js': [
        "import { exec } from 'node:child_process';",
        'exec(`convert ${req.query.name}`);',
        'db.query(`SELECT id FROM users WHERE name = ${name}`);',
        'eval(input);',
      ].join('\n'),
    });
    const result = runSkill('security-check/security-check', ['.'], cwd);
    assert.deepEqual(ruleIds(result.stdout), ['SC001', 'SC002', 'SC003']);
    assert.equal(result.status, 1);
  });

  it('同名メソッドの定義や RegExp の exec を、シェル実行と間違えない', (t) => {
    const cwd = project(t, {
      'command.js': 'class Command {\n  async exec (args) { return this.run(args); }\n}\nnew Command().exec(list);\n',
      'mixed.js': "import { execFile } from 'node:child_process';\nclass Job {\n  async exec (args) { return execFile('ls', args); }\n}\n",
    });
    const result = runSkill('security-check/security-check', ['.'], cwd);
    assert.doesNotMatch(result.stdout, /SC003/);
    assert.equal(result.status, 0);
  });
});

describe('perf-review', () => {
  it('ループ内の問い合わせを検出し、一括取得は検出しない', (t) => {
    const cwd = project(t, {
      'bad.js': 'export async function f(ids) {\n  for (const id of ids) {\n    await prisma.user.findUnique({ where: { id } });\n  }\n}\n',
      'good.js': 'export async function g(ids) {\n  return prisma.user.findMany({ where: { id: { in: ids } } });\n}\n',
    });
    const { stdout } = runSkill('perf-review/perf-review', ['.'], cwd);
    assert.match(stdout, /bad\.js:3.*PR001/);
    assert.doesNotMatch(stdout, /good\.js/);
  });
});

describe('naming-review', () => {
  it('規約違反だけを報告する', (t) => {
    const cwd = project(t, {
      'a.jsx': [
        "const Base = require('./base.js');",
        'const MAX_ITEMS = 3;',
        'export function Button() { return <b />; }',
        'function load_user() {}',
        'class http_client {}',
      ].join('\n'),
    });
    const result = runSkill('naming-review/naming-review', ['.'], cwd);
    assert.match(result.stdout, /`load_user`.*`loadUser`/);
    assert.match(result.stdout, /`http_client`.*`HttpClient`/);
    assert.doesNotMatch(result.stdout, /Base|MAX_ITEMS|Button/);
    assert.equal(result.status, 1);
  });
});

describe('sql-optimize', () => {
  it('JavaScript に埋め込まれた SQL も、元の行番号で報告する', (t) => {
    const cwd = project(t, { 'repo.js': "\nexport const q = `SELECT id FROM users\n  WHERE name LIKE '%abc'`;\n" });
    const { stdout } = runSkill('sql-optimize/sql-optimize', ['repo.js'], cwd);
    assert.match(stdout, /repo\.js:2/);
    assert.ok(ruleIds(stdout).length > 0);
  });
});
