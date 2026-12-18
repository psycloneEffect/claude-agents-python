import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { addFiles, git, project, runSkill } from './helpers.mjs';

describe('env-check', () => {
  it('未宣言・未設定・公開される秘密を報告し、値は出さない', (t) => {
    const secret = 'super-' + 'secret-value';
    const cwd = project(t, {
      '.env.example': 'API_URL=\nDB_PASSWORD=\n',
      '.env.production': `API_URL=${secret}\nVITE_API_SECRET=${secret}\n`,
      'src/a.js': 'fetch(process.env.API_URL, process.env.MISSING_KEY, process.env.DB_PASSWORD);\n',
    });
    const result = runSkill('env-check/env-check', [], cwd);
    assert.match(result.stdout, /MISSING_KEY/);
    assert.match(result.stdout, /DB_PASSWORD/);
    assert.match(result.stdout, /VITE_API_SECRET/);
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(secret));
    assert.equal(result.status, 1);
  });
});

describe('commit-msg', () => {
  it('規約に沿うメッセージだけを通す', () => {
    const validate = (message) => runSkill('commit-msg/commit-msg', ['--validate', message]).status;
    assert.equal(validate('feat(auth): add SSO login'), 0);
    assert.equal(validate('SSO を追加した。'), 1);
  });
});

describe('changelog-writer', () => {
  it('package.json の版から、破壊的変更を含む次の版を求める', (t) => {
    const cwd = project(t, { 'package.json': { name: 'x', version: '1.4.2' } });
    git(cwd, 'init', '-q');
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-qm', 'chore: init');
    addFiles(cwd, { 'a.js': '1;\n' });
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-qm', 'feat(api)!: drop v1 endpoints');
    const { stdout, status } = runSkill('changelog-writer/changelog-writer', [], cwd);
    assert.equal(status, 0);
    assert.match(stdout, /2\.0\.0/);
    assert.match(stdout, /drop v1 endpoints/);
  });
});

describe('dev-skills', () => {
  it('同梱のスキルがすべて整合している', () => {
    const result = runSkill('dev-skills/skill-registry', ['audit']);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
});
