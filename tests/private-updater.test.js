'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const { createClient } = require('electron-updater/out/providerFactory');
const { findFile } = require('electron-updater/out/providers/Provider');
const core = require('../core');
const root = path.join(__dirname, '..');
const repo = 'whl555/my-claude-launcher';
const token = 'fake /+token&=?';
const payload = Buffer.from('fake installer, never executed');
const sha512 = createHash('sha512').update(payload).digest('base64');
const installer = 'my-claude-launcher-1.0.1-setup.exe';
const asset = (name, id) => ({ name, id,
  browser_download_url: `https://gitee.com/${repo}/releases/download/v1.0.1/${name}` });
const defaultAssets = () => [asset('latest.yml', 3991435), asset(installer, 3991436)];
const manifest = () => ({ version: '1.0.1', files: [{ url: installer, sha512 }], path: installer, sha512 });

function harness(options = {}) {
  const requests = [], downloads = [], notices = [], prompts = [], logs = [];
  const updater = new EventEmitter();
  let provider, installed = false;
  const assets = options.assets || defaultAssets();
  updater.setFeedURL = config => { provider = createClient(config, updater, { platform: 'win32', executor: {} }); };
  updater.checkForUpdates = async () => {
    if (options.checkError) throw options.checkError;
    if (options.pending) return new Promise(() => {});
    const updateInfo = await provider.getLatestVersion();
    return { isUpdateAvailable: options.available !== false, updateInfo };
  };
  updater.downloadUpdate = async () => {
    const info = await provider.getLatestVersion();
    // Exercise NSIS's actual selection helper: API URLs do not end in .exe.
    const file = findFile(provider.resolveFiles(info), 'exe');
    updater.logger.info(`Downloading ${file.url.href}`);
    downloads.push(file);
    assert.equal(file.info.sha512, createHash('sha512').update(payload).digest('base64'));
    if (options.downloadError) {
      updater.emit('error', options.downloadError);
      throw options.downloadError;
    }
  };
  updater.quitAndInstall = (...args) => { assert.deepEqual(args, [false, true]); installed = true; };
  const electron = { app: { isPackaged: options.packaged !== false },
    dialog: { showMessageBox: async (window, prompt) => {
      prompts.push(prompt);
      return { response: (options.answers || [0, 0])[prompts.length - 1] };
    } },
    net: { fetch: async (url, init) => {
      requests.push({ url: new URL(url), init });
      if (options.fetchError) throw options.fetchError;
      const pathname = new URL(url).pathname;
      return { ok: options.httpStatus == null, status: options.httpStatus || 200,
        json: async () => pathname.endsWith('/latest')
          ? (options.release || { id: 1410810, prerelease: false }) : assets,
        text: async () => options.raw || JSON.stringify(options.info || manifest()) };
    } } };
  const modules = { electron, 'electron-updater': { autoUpdater: updater }, './core': core,
    './launcher-config.json': { giteeRepo: options.repo || repo } };
  const context = { require: id => id in modules ? modules[id] : require(id), module: { exports: {} },
    URL, AbortSignal, setTimeout, clearTimeout,
    console: { log: (...args) => logs.push(args), info: (...args) => logs.push(args),
      warn: (...args) => logs.push(args), error: (...args) => logs.push(args) } };
  if (options.fastTimeout) {
    context.setTimeout = (fn, ms) => { assert.equal(ms, 8000); return setTimeout(fn, 0); };
  }
  vm.runInNewContext(fs.readFileSync(path.join(root, 'updater.js'), 'utf8'), context);
  return { requests, downloads, notices, prompts, logs, updater, installed: () => installed,
    run: () => context.module.exports.checkForUpdate({}, notice => notices.push(notice), token) };
}

function assertAPI(url, suffix) {
  assert.equal(url.origin, 'https://gitee.com');
  assert.equal(url.pathname, `/api/v5/repos/${repo}/releases/${suffix}`);
  assert.equal(url.searchParams.get('access_token'), token);
  assert.deepEqual([...url.searchParams.keys()], ['access_token']);
}

function assertNoToken(value) {
  const text = JSON.stringify(value);
  for (const secret of [token, encodeURIComponent(token), new URLSearchParams({ access_token: token })
    .toString().slice('access_token='.length)]) assert.equal(text.includes(secret), false);
}

test('private manifest and installer resolve to credentialed API attachment IDs with SHA512 intact', async () => {
  const h = harness({ raw: `version: 1.0.1\nfiles:\n  - url: ${installer}\n    sha512: ${sha512}\npath: ${installer}\nsha512: ${sha512}\n` });
  assert.equal(await h.run(), true);
  assertAPI(h.requests[0].url, 'latest');
  assertAPI(h.requests[1].url, '1410810/attach_files');
  for (const request of h.requests.slice(2)) {
    assertAPI(request.url, '1410810/attach_files/3991435/download');
    assert.ok(request.init.signal instanceof AbortSignal);
  }
  assert.equal(h.downloads.length, 1);
  assertAPI(h.downloads[0].url, '1410810/attach_files/3991436/download');
  assert.equal(h.downloads[0].info.sha512, sha512);
  assert.equal(h.updater.autoDownload, false);
  assert.equal(h.updater.autoInstallOnAppQuit, false);
  assert.equal(h.updater.allowDowngrade, false);
  assert.equal(h.updater.disableDifferentialDownload, true);
  assert.equal(h.installed(), true);
  assert.deepEqual(h.logs, []);
});

test('foreign URLs, traversal, packages and checksum-less manifests are rejected before prompting', async () => {
  for (const url of ['https://evil.example/evil-setup.exe', `https://gitee.com/${repo}/evil-setup.exe`,
    '//evil.example/evil-setup.exe', '../evil-setup.exe', 'C:\\evil-setup.exe', '/evil-setup.exe',
    '%2e%2e%2fevil-setup.exe', `${installer}?access_token=${token}`]) {
    const info = manifest(); info.files[0].url = url;
    const h = harness({ info });
    assert.equal(await h.run(), false);
    assert.equal(h.prompts.length, 0);
    assertNoToken(h.notices);
  }
  for (const info of [{ ...manifest(), path: 'https://evil.example/installer.exe' },
    { ...manifest(), packages: { x64: { path: 'https://evil.example/package.7z' } } },
    { version: '1.0.1', files: [{ url: installer }] }, null]) {
    const h = harness({ raw: JSON.stringify(info) });
    assert.equal(await h.run(), false);
    assert.equal(h.downloads.length, 0);
    assert.equal(h.prompts.length, 0);
  }
});

test('missing installer, unstable IDs and foreign repository metadata block downloads', async () => {
  const badID = defaultAssets(); badID[1].id = -1;
  const foreign = defaultAssets(); foreign[0].browser_download_url = 'https://gitee.com/foreign/repo/releases/download/v1/latest.yml';
  for (const options of [{ assets: [asset('latest.yml', 3991435)] }, { assets: badID },
    { assets: foreign }, { assets: [...defaultAssets(), asset(installer, 3991437)] },
    { release: { id: 0 } }, { release: { id: '1410810' } }, { release: { id: 1410810, prerelease: true } },
    { repo: '../untrusted' }, { info: { ...manifest(), files: [{ url: 'missing-setup.exe', sha512 }] } }]) {
    const h = harness(options);
    assert.equal(await h.run(), false);
    assert.equal(h.prompts.length, 0);
    assert.equal(h.downloads.length, 0);
  }
});

test('offline, unavailable, declined download and declined install do not interrupt launch', async () => {
  for (const options of [{ fetchError: new Error('offline') }, { httpStatus: 403 },
    { available: false }, { answers: [1] }, { packaged: false }]) {
    const h = harness(options);
    assert.equal(await h.run(), false);
    assert.equal(h.downloads.length, 0);
    assert.equal(h.installed(), false);
  }
  const h = harness({ answers: [0, 1] });
  assert.equal(await h.run(), false);
  assert.equal(h.downloads.length, 1);
  assert.equal(h.installed(), false);
});

test('eight-second check timeout leaves late updates unable to auto-download', async () => {
  const h = harness({ pending: true, fastTimeout: true });
  assert.equal(await h.run(), false);
  assert.equal(h.downloads.length, 0);
  assert.equal(h.updater.autoDownload, false);
  assert.match(h.notices[0].message, /更新检查超时/);
});

test('query, parser, download and event errors never expose raw or encoded tokens in UI or logs', async () => {
  const encoded = new URLSearchParams({ access_token: token }).toString().slice('access_token='.length);
  const error = new Error(`failed ${token} ${encodeURIComponent(token)} https://gitee.com/?access_token=${encoded}`);
  for (const options of [{ fetchError: error }, { checkError: error }, { downloadError: error },
    { raw: `version: [\n${token}\n${encodeURIComponent(token)}\n${encoded}` }]) {
    const h = harness(options);
    assert.equal(await h.run(), false);
    assert.ok(h.notices.length);
    assertNoToken(h.notices);
    assertNoToken(h.prompts);
    assert.deepEqual(h.logs, []);
  }
});
