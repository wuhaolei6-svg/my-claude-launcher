'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { validateSettings, parseEnvironment, launchEnvironment, updateFeed } = require('../core');
const root = path.join(__dirname, '..');

function load(file, modules, extra = {}) {
  const context = { require: id => id in modules ? modules[id] : require(id), module: { exports: {} },
    __dirname: root, process, Buffer, URL, AbortSignal, setTimeout, clearTimeout, setImmediate, ...extra };
  vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  return context.module.exports;
}

const key = 'sk-ant-test-not-a-real-key';
const environment = { ready: true, nodeDir: 'C:\\Private Node', claudePath: 'C:\\Claude\\claude.cmd' };
const asset = (name, url = `https://gitee.com/example/launcher/releases/download/v1.0.1/${name}`) =>
  ({ name, browser_download_url: url });
const assets = [asset('latest.yml'), asset('my-claude-launcher-1.0.1-setup.exe')];

test('renderer input cannot smuggle shell controls or an arbitrary registry', () => {
  assert.equal(validateSettings({ apiKey: key }).apiKey, key);
  for (const apiKey of ['', 'short', 'abc\n12345678', 'sk-ant-\u0000test', 'x'.repeat(513)]) {
    assert.throws(() => validateSettings({ apiKey }));
  }
  assert.throws(() => validateSettings({ apiKey: key, registry: 'https://evil.example' }));
});

test('progress output or an incomplete flag never counts as a working installation', () => {
  assert.deepEqual(parseEnvironment(`progress\r\n${JSON.stringify(environment)}\r\n`), environment);
  assert.throws(() => parseEnvironment('done'));
  assert.throws(() => parseEnvironment('{"ready":true}'));
  assert.equal(parseEnvironment('{"ready":false}').ready, false);
});

test('DeepSeek routing overrides stale credentials, models and cloud switches without passing the publisher token', () => {
  const parent = { PATH: 'C:\\Windows', Path: 'C:\\other', ANTHROPIC_AUTH_TOKEN: 'old',
    ANTHROPIC_API_KEY: 'old-key', ANTHROPIC_BASE_URL: 'https://old', ANTHROPIC_MODEL: 'claude-old',
    CLAUDE_CODE_USE_BEDROCK: '1', GITEE_TOKEN: 'publisher-token', HOME: 'home' };
  const env = launchEnvironment(parent, environment, key);
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, key);
  assert.equal(env.ANTHROPIC_BASE_URL, 'https://api.deepseek.com/anthropic');
  assert.equal(env.ANTHROPIC_MODEL, 'deepseek-flash[1m]');
  assert.equal(env.ANTHROPIC_DEFAULT_OPUS_MODEL, 'deepseek-flash[1m]');
  assert.equal(env.ANTHROPIC_DEFAULT_SONNET_MODEL, 'deepseek-flash[1m]');
  assert.equal(env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'deepseek-flash');
  assert.equal(env.CLAUDE_CODE_SUBAGENT_MODEL, 'deepseek-flash');
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, undefined);
  assert.equal(env.GITEE_TOKEN, undefined);
  assert.equal(Object.keys(env).filter(k => k.toLowerCase() === 'path').length, 1);
  assert.equal(env.Path, 'C:\\Private Node;C:\\Claude;C:\\Windows');
  assert.equal(parent.ANTHROPIC_AUTH_TOKEN, 'old');
});

test('update discovery rejects foreign, mismatched and incomplete attachment feeds', () => {
  assert.equal(updateFeed('example/launcher', assets), 'https://gitee.com/example/launcher/releases/download/v1.0.1/');
  assert.equal(updateFeed('example/launcher', []), null);
  for (const url of ['http://gitee.com/example/launcher/releases/download/v1/latest.yml',
    'https://evil.example/example/launcher/releases/download/v1/latest.yml',
    'https://gitee.com/other/launcher/releases/download/v1/latest.yml',
    'https://gitee.com/example/launcher/releases/download/v1/other.yml',
    'https://gitee.com/example/launcher/releases/download/v1/latest.yml?token=secret']) {
    assert.throws(() => updateFeed('example/launcher', [asset('latest.yml', url), assets[1]]));
  }
  assert.throws(() => updateFeed('../launcher', assets));
  assert.throws(() => updateFeed('example/launcher', [assets[0]]));
  assert.throws(() => updateFeed('example/launcher', [assets[0], asset('old-setup.exe',
    'https://gitee.com/example/launcher/releases/download/v0/old-setup.exe')]));
});

function mockUpdater(check, answer = 1) {
  const updater = new EventEmitter();
  let downloads = 0;
  updater.setFeedURL = () => {};
  updater.checkForUpdates = () => check(updater);
  updater.downloadUpdate = async () => { downloads++; };
  updater.quitAndInstall = () => { throw new Error('unexpected installation'); };
  const electron = { app: { isPackaged: true }, dialog: { showMessageBox: async () => ({ response: answer }) },
    net: { fetch: async url => ({ ok: true, json: async () => url.endsWith('/latest') ? { id: 42, prerelease: false } : assets }) } };
  const module = load('updater.js', { electron, 'electron-updater': { autoUpdater: updater },
    './core': require('../core'), './launcher-config.json': { giteeRepo: 'example/launcher' } });
  return { module, updater, downloads: () => downloads };
}

test('offline update checks and declining an update never block normal launch', async () => {
  const offline = mockUpdater(() => Promise.reject(new Error('offline')));
  assert.equal(await offline.module.checkForUpdate({}, () => {}), false);
  const declined = mockUpdater(updater => {
    updater.emit('update-available', {});
    return Promise.resolve({ isUpdateAvailable: true, updateInfo: { version: '1.0.1' } });
  });
  assert.equal(await declined.module.checkForUpdate({}, () => {}), false);
  assert.equal(declined.downloads(), 0);
});

test('successful install returns busy=false and enables launch, and IPC rejects subframes', async () => {
  const handlers = new Map();
  let browser;
  class Window extends EventEmitter {
    constructor() {
      super(); browser = this;
      this.webContents = new EventEmitter();
      this.webContents.mainFrame = {};
      this.webContents.send = () => {};
      this.webContents.setWindowOpenHandler = () => {};
    }
    isDestroyed() { return false; }
    loadURL() { queueMicrotask(() => this.webContents.emit('did-finish-load')); }
  }
  const app = new EventEmitter();
  app.isPackaged = false;
  app.requestSingleInstanceLock = () => true;
  app.getPath = name => `/tmp/launcher-${name}`;
  app.whenReady = () => Promise.resolve();
  app.quit = () => {};
  const mockFS = {
    readFile: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
    mkdir: async () => {}, writeFile: async () => {}, rename: async () => {}, stat: async () => ({ isDirectory: () => true })
  };
  load('main.js', {
    electron: { app, BrowserWindow: Window, ipcMain: { handle: (name, action) => handlers.set(name, action) },
      dialog: {}, safeStorage: { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value) } },
    'node:fs/promises': mockFS,
    'node:child_process': { spawn: () => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.stdout.setEncoding = child.stderr.setEncoding = () => {};
      queueMicrotask(() => { child.stdout.emit('data', JSON.stringify(environment) + '\n'); child.emit('close', 0); });
      return child;
    } },
    './core': require('../core'), './updater': { checkForUpdate: async () => false }
  }, { process: { ...process, platform: 'win32', arch: 'x64', argv: ['electron', '--settings'] } });
  await new Promise(resolve => setImmediate(resolve));
  const event = { sender: browser.webContents, senderFrame: browser.webContents.mainFrame };
  const result = await handlers.get('launcher:install')(event, { apiKey: key });
  assert.equal(result.ok, true);
  assert.equal(result.state.ready, true);
  assert.equal(result.state.busy, false);
  await assert.rejects(() => handlers.get('launcher:install')({ ...event, senderFrame: {} }, { apiKey: key }));
  const visible = await handlers.get('launcher:state')(event);
  assert.equal(JSON.stringify(visible).includes(key), false);
});

test('legacy shared keys are not reused; runtime user keys persist while the working directory and updater token stay separate', async () => {
  const userKey = 'test-runtime-key-for-migration';
  const giteeToken = 'test-gitee-token-for-migration';
  let saved;
  let decryptions = 0;
  const legacy = { provider: 'deepseek', encryptedKey: Buffer.from('legacy-shared-key').toString('base64'),
    workDir: 'C:\\Projects', registry: 'https://registry.npmjs.org' };
  const mockFS = {
    readFile: async file => file.endsWith('bundled-secrets.json') ? JSON.stringify({ giteeToken }) : JSON.stringify(saved || legacy),
    mkdir: async () => {}, writeFile: async (_file, data) => { saved = JSON.parse(data); }, rename: async () => {}
  };
  const app = { isPackaged: false, requestSingleInstanceLock: () => false, quit() {}, getPath: () => '/tmp/test-userdata' };
  const modules = {
    electron: { app, safeStorage: { isEncryptionAvailable: () => true,
      encryptString: value => Buffer.from(value), decryptString: value => { decryptions++; return value.toString(); } } },
    'node:fs/promises': mockFS, './core': require('../core'), './updater': {}
  };
  const context = { require: id => id in modules ? modules[id] : require(id), module: { exports: {} },
    __dirname: root, process, Buffer, URL, setTimeout, clearTimeout };
  const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8') +
    '\nmodule.exports = { prepare: async () => { bundled = await loadBundledSecrets(); return loadConfig(); }, saveConfig };';
  vm.runInNewContext(source, context);
  const migrated = await context.module.exports.prepare();
  assert.equal(migrated.apiKey, '');
  assert.equal(decryptions, 0);
  assert.equal(migrated.workDir, 'C:\\Projects');
  await context.module.exports.saveConfig({ ...migrated, apiKey: userKey });
  assert.equal(saved.keySource, 'user');
  assert.equal(Buffer.from(saved.encryptedKey, 'base64').toString(), userKey);
  assert.equal((await context.module.exports.prepare()).apiKey, userKey);
  assert.equal(JSON.stringify(saved).includes(giteeToken), false);
});

test('first launch waits for a user key; cancellation and encryption failures are safe, then bootstrap and repair use only the runtime key', async () => {
  for (const failAtStart of [false, true]) {
    const handlers = new Map();
    const calls = [];
    const updateTokens = [];
    const userKey = 'test-runtime-user-key';
    const giteeToken = 'test-gitee-auto-start-token';
    let browser;
    let quit = false;
    let savedConfig;
    let encryptionAvailable = true;
    const openedPages = [];
    let failNextInstall = failAtStart;
    class Window extends EventEmitter {
      constructor() {
        super(); browser = this;
        this.webContents = new EventEmitter(); this.webContents.mainFrame = {};
        this.webContents.send = () => {}; this.webContents.setWindowOpenHandler = () => {};
      }
      isDestroyed() { return false; }
      loadURL() { queueMicrotask(() => this.webContents.emit('did-finish-load')); }
    }
    const app = new EventEmitter();
    app.isPackaged = true; app.requestSingleInstanceLock = () => true;
    app.getPath = name => `/tmp/auto-start-${name}`;
    app.whenReady = () => Promise.resolve(); app.quit = () => { quit = true; };
    const mockFS = {
      readFile: async file => {
        if (file.endsWith('bundled-secrets.json')) return JSON.stringify({ giteeToken });
        if (savedConfig) return JSON.stringify(savedConfig);
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      },
      mkdir: async () => {}, writeFile: async (_file, data) => { savedConfig = JSON.parse(data); },
      rename: async () => {}, stat: async () => ({ isDirectory: () => true })
    };
    load('main.js', {
      electron: { app, BrowserWindow: Window, ipcMain: { handle: (name, action) => handlers.set(name, action) },
        dialog: {}, shell: { openExternal: async url => { openedPages.push(url); } },
        safeStorage: { isEncryptionAvailable: () => encryptionAvailable, encryptString: value => Buffer.from(value),
          decryptString: value => value.toString() } },
      'node:fs/promises': mockFS,
      'node:child_process': { spawn: (_command, args, options) => {
        calls.push({ args, options });
        const child = new EventEmitter(); child.unref = () => {};
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
        child.stdout.setEncoding = child.stderr.setEncoding = () => {};
        queueMicrotask(() => {
          if (args.includes('-NoExit')) return child.emit('spawn');
          const check = args.includes('-CheckOnly');
          if (!check && failNextInstall) {
            failNextInstall = false; child.stderr.emit('data', 'network unavailable'); return child.emit('close', 1);
          }
          child.stdout.emit('data', JSON.stringify(check ? { ready: false } : environment) + '\n');
          child.emit('close', 0);
        });
        return child;
      } },
      './core': require('../core'), './updater': { checkForUpdate: async (_window, _notify, token) => { updateTokens.push(token); return false; } }
    }, { process: { ...process, env: {}, platform: 'win32', arch: 'x64', resourcesPath: '/tmp/resources', argv: ['Launcher.exe'] } });
    await new Promise(resolve => setImmediate(resolve));
    const event = { sender: browser.webContents, senderFrame: browser.webContents.mainFrame };
    assert.equal(calls.length, 0);
    assert.equal((await handlers.get('launcher:state')(event)).state.needsKey, true);
    await handlers.get('launcher:key-page')(event, { url: 'https://evil.example' });
    assert.deepEqual(openedPages, ['https://platform.deepseek.com/api_keys']);
    assert.equal((await handlers.get('launcher:key-save')(event, { apiKey: 'short' })).ok, false);
    encryptionAvailable = false;
    assert.equal((await handlers.get('launcher:key-save')(event, { apiKey: userKey })).ok, false);
    assert.equal(savedConfig, undefined);
    assert.equal((await handlers.get('launcher:state')(event)).state.busy, false);
    encryptionAvailable = true;
    assert.equal((await handlers.get('launcher:key-cancel')(event)).state.needsKey, false);
    assert.equal(calls.length, 0);
    assert.equal((await handlers.get('launcher:key-open')(event)).state.needsKey, true);
    assert.equal((await handlers.get('launcher:key-save')(event, { apiKey: userKey })).ok, true);
    assert.equal(savedConfig.keySource, 'user');
    await new Promise(resolve => setImmediate(resolve));
    if (failAtStart) {
      assert.equal(quit, false);
      const initial = (await handlers.get('launcher:state')(event)).state;
      assert.equal(initial.busy, false);
      assert.equal(initial.ready, false);
      assert.equal(calls.some(call => call.args.includes('-NoExit')), false);
      assert.equal((await handlers.get('launcher:install')(event, { apiKey: '' })).ok, true);
      assert.equal((await handlers.get('launcher:launch')(event)).ok, true);
    } else {
      assert.equal(updateTokens[0], giteeToken);
    }
    assert.equal(quit, true);
    const terminal = calls.find(call => call.args.includes('-NoExit'));
    assert.equal(terminal.options.env.ANTHROPIC_AUTH_TOKEN, userKey);
    assert.equal(terminal.options.env.ANTHROPIC_MODEL, 'deepseek-flash[1m]');
    assert.equal(terminal.options.env.GITEE_TOKEN, undefined);
    assert.equal(terminal.args.join(' ').includes(userKey), false);
    assert.equal(JSON.stringify((await handlers.get('launcher:state')(event)).state).includes(giteeToken), false);
  }
});
