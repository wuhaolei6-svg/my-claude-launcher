'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.join(__dirname, '..');

test('updater bundles only its Gitee token, even if an old DeepSeek key exists in the build environment', () => {
  const deepseekKey = 'test-deepseek-key-not-a-real-credential';
  const giteeToken = 'test-gitee-token-not-a-real-credential';
  for (const inheritedKey of [undefined, deepseekKey]) {
    const env = { ...process.env, GITEE_TOKEN: giteeToken };
    if (inheritedKey) env.DEEPSEEK_API_KEY = inheritedKey;
    else delete env.DEEPSEEK_API_KEY;
    const result = spawnSync(process.execPath, ['scripts/build-bundled.js'], { cwd: root, encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    const file = result.stdout.trim();
    try {
      const config = JSON.parse(fs.readFileSync(file, 'utf8'));
      const resource = config.extraResources.find(item => item.to === 'bundled-secrets.json');
      assert.equal(resource.from.startsWith(root + path.sep), false);
      const content = fs.readFileSync(resource.from, 'utf8');
      assert.deepEqual(JSON.parse(content), { giteeToken });
      assert.equal(content.includes(deepseekKey), false);
      assert.equal(fs.readFileSync(file, 'utf8').includes(giteeToken), false);
      assert.equal(result.stdout.includes(giteeToken), false);
    } finally { fs.rmSync(path.dirname(file), { recursive: true, force: true }); }
  }
});

test('a DeepSeek key cannot substitute for the required Gitee update token', () => {
  const env = { ...process.env, DEEPSEEK_API_KEY: 'test-unused-model-key' };
  delete env.GITEE_TOKEN;
  const result = spawnSync(process.execPath, ['scripts/build-bundled.js'], { cwd: root, encoding: 'utf8', env });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
});
