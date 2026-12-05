'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');

test('explicit credential bundling writes a separate resource outside source and keeps values out of build config', () => {
  const deepseekKey = 'test-deepseek-key-not-a-real-credential';
  const giteeToken = 'test-gitee-token-not-a-real-credential';
  const result = spawnSync(process.execPath, ['scripts/build-bundled.js'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, DEEPSEEK_API_KEY: deepseekKey, GITEE_TOKEN: giteeToken }
  });
  assert.equal(result.status, 0, result.stderr);
  const file = result.stdout.trim();
  try {
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    const resource = config.extraResources.find(item => item.to === 'bundled-secrets.json');
    assert.ok(resource);
    assert.equal(resource.from.startsWith(root + path.sep), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(resource.from, 'utf8')), { deepseekKey, giteeToken });
    assert.equal(fs.readFileSync(file, 'utf8').includes(deepseekKey), false);
    assert.equal(fs.readFileSync(file, 'utf8').includes(giteeToken), false);
    assert.equal(result.stdout.includes(giteeToken), false);
  } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
});

test('missing build credentials fail rather than producing an anonymously unusable private-update package', () => {
  const env = { ...process.env };
  delete env.GITEE_TOKEN;
  delete env.DEEPSEEK_API_KEY;
  const result = spawnSync(process.execPath, ['scripts/build-bundled.js'], { cwd: root, encoding: 'utf8', env });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
});
