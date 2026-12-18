import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { project, runSkill } from './helpers.mjs';

const CART = `/**
 * @param {number} price
 * @param {number} rate
 * @returns {number}
 */
export function discount(price, rate) {
  if (price < 0) throw new RangeError('price');
  return price * rate;
}
function inner(a) { return a; }
export { inner as outer };
`;

describe('test-gen', () => {
  it('package.json からフレームワークを選び、公開名で import する', (t) => {
    const cwd = project(t, { 'package.json': { devDependencies: { jest: '^30.0.0' } }, 'cart.js': CART });
    const { stdout, status } = runSkill('test-gen/test-gen', ['cart.js'], cwd);
    assert.equal(status, 0);
    assert.doesNotMatch(stdout, /vitest/);
    assert.match(stdout, /outer as inner/);
    assert.match(stdout, /toThrow\(RangeError\)/);
  });

  it('未記入の骨組みは、成功扱いにならない', (t) => {
    const cwd = project(t, { 'package.json': { type: 'module' }, 'cart.js': CART });
    const { stdout } = runSkill('test-gen/test-gen', ['cart.js', '--framework', 'node'], cwd);
    writeFileSync(join(cwd, 'cart.test.js'), stdout);
    // 親の node --test の報告形式を引き継がせない。
    const { NODE_TEST_CONTEXT: _, ...env } = process.env;
    const run = spawnSync(process.execPath, ['--test', 'cart.test.js'], { cwd, env, encoding: 'utf8' });
    assert.notEqual(run.status, 0);
    assert.match(run.stdout + run.stderr, /未記入/);
    assert.doesNotMatch(run.stdout + run.stderr, /SyntaxError/);
  });
});

describe('edge-case-finder', () => {
  it('引数の型に応じた境界値を出す', (t) => {
    const cwd = project(t, { 'cart.js': CART });
    const { stdout } = runSkill('edge-case-finder/edge-case-finder', ['cart.js', 'discount'], cwd);
    assert.match(stdout, /NaN/);
    assert.doesNotMatch(stdout, /inner/);
  });
});

describe('doc-gen', () => {
  it('JSDoc のない公開関数だけを対象にする', (t) => {
    const cwd = project(t, { 'a.js': `${CART}export const add = (a, b = 1) => a + b;\n` });
    const { stdout } = runSkill('doc-gen/doc-gen', ['.'], cwd);
    assert.match(stdout, /`add`/);
    assert.doesNotMatch(stdout, /`discount`/);
  });
});

describe('api-doc', () => {
  it('Express のパスと接頭辞を OpenAPI に変換する', (t) => {
    const cwd = project(t, {
      'server.js': "import express from 'express';\nconst app = express();\nconst router = express.Router();\nrouter.get('/users/:id', show);\napp.use('/api', router);\n",
    });
    const { stdout } = runSkill('api-doc/api-doc', ['server.js'], cwd);
    const spec = JSON.parse(stdout);
    assert.equal(spec.openapi, '3.1.0');
    assert.equal(spec.paths['/api/users/{id}'].get.parameters[0].name, 'id');
  });
});

describe('task-breakdown', () => {
  const leaf = (id, extra = {}) => ({ id, title: id, estimate_h: 4, acceptance: ['動く'], ...extra });

  it('依存順に並べる', (t) => {
    const cwd = project(t, { 'tasks.json': { id: 'E', title: 'E', children: [leaf('T2', { depends_on: ['T1'] }), leaf('T1')] } });
    const { stdout, status } = runSkill('task-breakdown/task-breakdown', ['tasks.json'], cwd);
    assert.equal(status, 0);
    assert.match(stdout, /T1 → T2/);
  });

  it('循環した依存を終了コード 1 で拒む', (t) => {
    const cwd = project(t, {
      'tasks.json': { id: 'E', title: 'E', children: [leaf('T1', { depends_on: ['T2'] }), leaf('T2', { depends_on: ['T1'] })] },
    });
    assert.equal(runSkill('task-breakdown/task-breakdown', ['tasks.json'], cwd).status, 1);
  });
});
