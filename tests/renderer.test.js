'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const renderer = path.join(__dirname, '..', 'renderer');
const html = fs.readFileSync(path.join(renderer, 'index.html'), 'utf8');
const script = fs.readFileSync(path.join(renderer, 'installer.js'), 'utf8');
const fakeKey = 'test-only-secret-never-a-real-key';
const idle = { needsKey: false, hasKey: false, ready: false, busy: false,
  message: '请设置密钥', error: false, workDir: '', registry: 'https://registry.npmjs.org' };
const flush = () => new Promise(resolve => setImmediate(resolve));

async function setup(initial = {}, overrides = {}) {
  let state = { ...idle, ...initial };
  let status;
  const calls = [];
  const elements = {};
  for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) {
    const listeners = {};
    const attributes = {};
    elements[id] = { value: '', textContent: '', disabled: false, hidden: false, open: false,
      parentElement: { classList: { toggle() {} } },
      addEventListener(type, listener) { listeners[type] = listener; },
      setAttribute(name, value) { attributes[name] = value; },
      getAttribute(name) { return attributes[name]; },
      focus() { this.focused = true; },
      showModal() { this.open = true; this.opens = (this.opens || 0) + 1; },
      close() { this.open = false; },
      async fire(type) {
        const event = { prevented: false, preventDefault() { this.prevented = true; } };
        await listeners[type](event);
        return event;
      } };
  }
  elements.registry.value = idle.registry;
  const bridge = { onStatus(callback) { status = callback; } };
  const handlers = {
    state: () => ({ ok: true, state }),
    requestKey: () => ({ ok: true, state: state = { ...state, needsKey: true } }),
    cancelKey: () => ({ ok: true, state: state = { ...state, needsKey: false } }),
    saveKey: () => ({ ok: true, state: state = { ...state, needsKey: false, hasKey: true } }),
    openKeyPage: () => ({ ok: true }),
    chooseDirectory: () => ({ ok: true, state: state = { ...state, workDir: 'test-directory' } }),
    install: () => ({ ok: true, state }),
    launch: () => ({ ok: true, state }),
    ...overrides
  };
  for (const [name, handler] of Object.entries(handlers)) bridge[name] = (...args) => {
    calls.push({ name, args });
    return Promise.resolve(handler(...args));
  };
  vm.runInNewContext(script, { document: { getElementById: id => {
    assert.ok(elements[id], `Missing HTML element ${id}`);
    return elements[id];
  } }, window: { launcher: bridge } }, { filename: 'installer.js' });
  await flush();
  return { elements, calls, update(next) { state = { ...state, ...next }; status(state); } };
}

test('native labelled password dialog and instructions replace inline/shared credentials', () => {
  assert.match(html, /<dialog id="key-dialog" aria-labelledby="key-title"/);
  const modal = html.slice(html.indexOf('<dialog'));
  assert.match(modal, /id="api-key"[^>]*type="password"/);
  assert.doesNotMatch(html.slice(0, html.indexOf('<dialog')), /id="api-key"/);
  for (const instruction of ['开发者平台', '创建 API Key', '复制密钥', 'API 余额', '加密保存']) {
    assert.ok(modal.includes(instruction));
  }
  assert.match(html, /v1\.0\.2/);
  assert.doesNotMatch(html + script, /bundledKey|内置密钥|内置凭证|内置 DeepSeek|https:\/\/platform/);
});

test('startup and status updates auto-open once, then close and erase password', async () => {
  const { elements: e, update } = await setup({ needsKey: true });
  assert.equal(e['key-dialog'].open, true);
  assert.equal(e['api-key'].focused, true);
  assert.equal(e.install.disabled, true);
  assert.equal(e.launch.disabled, true);
  e['api-key'].value = fakeKey;
  update({ message: '等待密钥' });
  assert.equal(e['key-dialog'].opens, 1);
  assert.equal(e['api-key'].value, fakeKey);
  update({ needsKey: false });
  assert.equal(e['key-dialog'].open, false);
  assert.equal(e['api-key'].value, '');
  update({ needsKey: true });
  assert.equal(e['key-dialog'].opens, 2);
});

test('cancel button and Escape notify main without saving; settings can reopen', async () => {
  for (const [id, event] of [['cancel-key', 'click'], ['key-dialog', 'cancel']]) {
    const { elements: e, calls } = await setup({ needsKey: true });
    e['api-key'].value = fakeKey;
    assert.equal((await e[id].fire(event)).prevented, true);
    assert.equal(e['key-dialog'].open, false);
    assert.equal(e['api-key'].value, '');
    assert.equal(calls.filter(c => c.name === 'cancelKey').length, 1);
    assert.equal(calls.some(c => c.name === 'saveKey'), false);
    assert.equal(e['request-key'].disabled, false);
    assert.equal(e.choose.disabled, false);
    assert.equal(e.registry.disabled, false);
    await e.choose.fire('click');
    assert.equal(e.directory.value, 'test-directory');
    await e['request-key'].fire('click');
    assert.equal(e['key-dialog'].open, true);
  }
});

test('invalid save and thrown IPC errors keep dialog open without exposing secrets', async () => {
  for (const fail of [
    () => ({ ok: false, error: `Rejected ${fakeKey}`, state: { ...idle, message: fakeKey } }),
    () => { throw new Error(fakeKey); }
  ]) {
    let input;
    const { elements: e, calls } = await setup({ needsKey: true }, {
      saveKey: () => { assert.equal(input.value, ''); return fail(); }
    });
    input = e['api-key'];
    input.value = fakeKey;
    await e['key-form'].fire('submit');
    assert.equal(e['key-dialog'].open, true);
    assert.equal(input.value, '');
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.equal(e['key-error'].hidden, false);
    assert.match(e['key-error'].textContent, /密钥未保存/);
    assert.equal(calls.find(c => c.name === 'saveKey').args[0], fakeKey);
    for (const element of Object.values(e)) assert.equal(element.textContent.includes(fakeKey), false);
  }
});

test('successful save clears password and waits for asynchronous readiness before launch', async () => {
  const { elements: e, calls, update } = await setup({ needsKey: true });
  e['api-key'].value = fakeKey;
  await e['key-form'].fire('submit');
  assert.equal(e['key-dialog'].open, false);
  assert.equal(e['api-key'].value, '');
  assert.equal(e.install.disabled, false);
  assert.equal(e.launch.disabled, true);
  assert.equal(calls.some(c => c.name === 'install' || c.name === 'launch'), false);
  update({ ready: true });
  assert.equal(e.launch.disabled, false);
  await e.installer.fire('submit');
  const options = calls.find(c => c.name === 'install').args[0];
  assert.deepEqual(Object.keys(options), ['registry']);
  await e.launch.fire('click');
  assert.equal(calls.filter(c => c.name === 'launch').length, 1);
  update({ needsKey: true });
  assert.equal(e.install.disabled, true);
  assert.equal(e.launch.disabled, true);
  await e.installer.fire('submit');
  await e.launch.fire('click');
  assert.equal(calls.filter(c => c.name === 'install').length, 1);
  assert.equal(calls.filter(c => c.name === 'launch').length, 1);
});

test('platform action sends no URL and pending/busy guards suppress repeated IPC', async () => {
  let finish;
  const { elements: e, calls, update } = await setup({ needsKey: true }, {
    openKeyPage: () => new Promise(resolve => { finish = resolve; })
  });
  const opening = e['open-key-page'].fire('click');
  assert.equal(e['save-key'].disabled, true);
  await e['open-key-page'].fire('click');
  await e['request-key'].fire('click');
  await e['key-form'].fire('submit');
  assert.equal((await e['key-dialog'].fire('cancel')).prevented, true);
  assert.equal(e['key-dialog'].open, true);
  assert.equal(calls.filter(c => c.name === 'openKeyPage').length, 1);
  assert.deepEqual(calls.find(c => c.name === 'openKeyPage').args, []);
  assert.equal(calls.some(c => c.name === 'saveKey' || c.name === 'cancelKey'), false);
  finish({ ok: true });
  await opening;
  update({ busy: true });
  const count = calls.length;
  await e.choose.fire('click');
  await e['open-key-page'].fire('click');
  await e['key-form'].fire('submit');
  await e['cancel-key'].fire('click');
  assert.equal(calls.length, count);
  update({ busy: false });
  await e['cancel-key'].fire('click');
  assert.equal(e['key-dialog'].open, false);
});
