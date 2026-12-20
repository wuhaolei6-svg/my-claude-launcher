'use strict';

const { app, BrowserWindow, ipcMain, dialog, safeStorage, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { validateSettings, parseEnvironment, launchEnvironment } = require('./core');
const { checkForUpdate } = require('./updater');

let window;
let environment;
let config;
let bundled = {};
let busy = false;
let installingChild = null;
let state = { ready: false, busy: true, message: '正在检查环境…', workDir: '' };
const settingsMode = process.argv.includes('--settings') || !app.isPackaged;
const scriptDir = () => path.join(app.isPackaged ? process.resourcesPath : __dirname, 'scripts');
const configPath = () => path.join(app.getPath('userData'), 'settings.json');
const installDir = () => path.join(app.getPath('userData'), 'env');

function notify(update) {
  state = { ...state, ...update, log: '' };
  if (window && !window.isDestroyed()) window.webContents.send('launcher:status', { ...state, log: update.log || '' });
}

async function loadBundledSecrets() {
  const file = path.join(app.isPackaged ? process.resourcesPath : __dirname, 'bundled-secrets.json');
  let raw;
  try { raw = await fs.readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw new Error('无法读取构建凭证文件。'); }
  try {
    const value = JSON.parse(raw);
    if (typeof value.giteeToken !== 'string' || !/^[A-Za-z0-9_-]{8,512}$/.test(value.giteeToken)) {
      throw new Error('Invalid token');
    }
    return { giteeToken: value.giteeToken };
  } catch { throw new Error('构建凭证文件格式无效。'); }
}

async function loadConfig() {
  const defaults = { apiKey: '', registry: 'https://registry.npmjs.org', workDir: app.getPath('home') };
  let raw;
  try { raw = await fs.readFile(configPath(), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return defaults; throw error; }
  const saved = JSON.parse(raw);
  const base = {
    ...defaults,
    registry: ['https://registry.npmjs.org', 'https://registry.npmmirror.com'].includes(saved.registry) ? saved.registry : defaults.registry,
    workDir: typeof saved.workDir === 'string' ? saved.workDir : defaults.workDir
  };
  // Older versions did not distinguish bundled keys from user input. Require one explicit confirmation instead of silently reusing the shared key.
  if (saved.provider !== 'deepseek' || saved.keySource !== 'user') return base;
  if (!safeStorage.isEncryptionAvailable()) throw new Error('系统密钥加密不可用。');
  const apiKey = safeStorage.decryptString(Buffer.from(saved.encryptedKey, 'base64'));
  return { ...validateSettings({ apiKey, registry: base.registry }), workDir: base.workDir };
}

async function saveConfig(next) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('系统密钥加密不可用，密钥未保存。');
  const saved = {
    provider: 'deepseek',
    keySource: 'user',
    encryptedKey: safeStorage.encryptString(next.apiKey).toString('base64'),
    workDir: next.workDir,
    registry: next.registry
  };
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  const temporary = `${configPath()}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(saved, null, 2), { mode: 0o600 });
  await fs.rename(temporary, configPath());
}

function terminateInstall() {
  if (!installingChild) return;
  try {
    spawn('taskkill.exe', ['/PID', String(installingChild.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } catch {}
}

function runInstaller(checkOnly, registry) {
  return new Promise((resolve, reject) => {
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', path.join(scriptDir(), 'install.ps1'), '-InstallDir', installDir()];
    if (checkOnly) args.push('-CheckOnly');
    else args.push('-Registry', registry);
    const child = spawn('powershell.exe', args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    installingChild = child;
    let output = '';
    let errors = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      // Kill npm/native installer descendants too, before permitting a retry.
      const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.once('error', () => child.kill());
    }, checkOnly ? 30000 : 15 * 60 * 1000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', text => {
      output = (output + text).slice(-65536);
      if (!checkOnly) notify({ message: '正在安装，请勿关闭窗口…', log: text.slice(-4000) });
    });
    child.stderr.on('data', text => { errors = (errors + text).slice(-4000); });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => {
      clearTimeout(timer);
      if (installingChild === child) installingChild = null;
      if (timedOut) return reject(new Error('环境检测或安装超时，请检查网络后重试。'));
      if (code !== 0) return reject(new Error(errors || `环境脚本失败，退出码 ${code}。`));
      try { resolve(parseEnvironment(output)); } catch (error) { reject(error); }
    });
  });
}

async function launchClaude() {
  if (busy || state.busy) throw new Error('请等待当前操作完成。');
  if (!environment?.ready || !config?.apiKey || state.needsKey) throw new Error('请先设置 DeepSeek API Key 并完成环境安装。');
  if (!(await fs.stat(config.workDir)).isDirectory()) throw new Error('工作目录不存在，请重新选择。');
  const env = launchEnvironment(process.env, environment, config.apiKey);
  // PowerShell invokes an environment-held path without CMD's second expansion of % or &.
  // The visible terminal is independent of Electron and survives app.quit().
  await new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NoExit', '-Command',
      '& $env:MY_CLAUDE_COMMAND'], {
      detached: true, stdio: 'ignore', windowsHide: false, cwd: config.workDir, env
    });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  app.quit();
}

function handle(channel, action) {
  ipcMain.handle(channel, async (event, input) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
      throw new Error('IPC 来源无效。');
    }
    try { return { ok: true, ...(await action(input)) }; }
    catch (error) {
      const message = [config?.apiKey, bundled.giteeToken, input?.apiKey].filter(value => typeof value === 'string' && value)
        .reduce((text, secret) => text.split(secret).join('[已隐藏密钥]'), error.message);
      notify({ message, error: true });
      return { ok: false, error: message };
    }
  });
}

async function initialize() {
  try {
    notify({ busy: true, ready: false, error: false, message: '正在检查配置和环境…' });
    bundled = await loadBundledSecrets();
    config = await loadConfig();
    notify({ hasKey: !!config.apiKey, needsKey: false, workDir: config.workDir, registry: config.registry });
    if (!config.apiKey) {
      notify({ busy: false, needsKey: true, message: '请先获取并设置你自己的 DeepSeek API Key。' });
      return;
    }
    if (process.platform !== 'win32' || process.arch !== 'x64') {
      throw new Error('安装和启动功能仅支持 Windows 10/11 x64；当前平台可查看界面。');
    }
    environment = await runInstaller(true);
    if (!environment.ready && !settingsMode) {
      busy = true;
      notify({ busy: true, message: '首次启动：正在自动安装 Node.js 和 Claude Code…' });
      try {
        environment = await runInstaller(false, config.registry);
        if (!environment.ready) throw new Error('自动安装后的环境验证未通过。');
        await saveConfig(config);
      } finally { busy = false; }
    }
    notify({ ready: environment.ready, busy: false,
      message: environment.ready ? 'DeepSeek 环境已就绪。' : '请安装或修复环境。' });
    if (state.ready && !settingsMode) {
      notify({ busy: true, message: '正在检查启动器更新…' });
      const installingUpdate = await checkForUpdate(window, notify, bundled.giteeToken);
      notify({ busy: false, message: '环境已就绪。' });
      if (!installingUpdate) await launchClaude();
    }
  } catch (error) {
    notify({ busy: false, message: error.message, error: true });
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (window) { window.restore(); window.focus(); } });
  app.whenReady().then(() => {
    const page = pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).href;
    window = new BrowserWindow({
      width: 760, height: 680, minWidth: 620, minHeight: 590,
      title: 'Claude Code 一键启动器', autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname, 'preload.js'),
        nodeIntegration: false, contextIsolation: true, sandbox: true }
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => { if (url !== page) event.preventDefault(); });
    window.on('close', event => {
      if (busy) { terminateInstall(); busy = false; notify({ message: '已停止安装，正在关闭…' }); }
    });
    handle('launcher:state', async () => ({ state }));
    handle('launcher:key-page', async () => {
      await shell.openExternal('https://platform.deepseek.com/api_keys');
      return {};
    });
    handle('launcher:key-open', async () => {
      if (busy || state.busy) throw new Error('请等待当前操作完成。');
      notify({ needsKey: true, error: false, message: '请输入你自己的 DeepSeek API Key。' });
      return { state };
    });
    handle('launcher:key-cancel', async () => {
      if (busy || state.busy) throw new Error('请等待当前操作完成。');
      notify({ needsKey: false, hasKey: !!config?.apiKey, ready: !!(environment?.ready && config?.apiKey), error: false,
        message: config?.apiKey ? '已保留现有密钥。' : '尚未设置密钥，点击“设置密钥”继续。' });
      return { state };
    });
    handle('launcher:key-save', async input => {
      if (busy || state.busy) throw new Error('请等待当前操作完成。');
      const next = { ...validateSettings({ apiKey: input?.apiKey, registry: config?.registry }),
        workDir: state.workDir || config?.workDir || app.getPath('home') };
      notify({ busy: true, error: false, message: '正在加密保存密钥…' });
      try {
        await saveConfig(next);
        config = next;
        notify({ needsKey: false, hasKey: true, message: '密钥已在本机加密保存。' });
      } finally { notify({ busy: false }); }
      setImmediate(initialize);
      return { state };
    });
    handle('launcher:directory', async () => {
      if (busy || state.busy) throw new Error('请等待当前操作完成。');
      const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'], defaultPath: state.workDir });
      if (!result.canceled) {
        const workDir = result.filePaths[0];
        const next = { ...config, workDir };
        if (config?.apiKey) await saveConfig(next);
        config = next;
        notify({ workDir });
      }
      return { state };
    });
    handle('launcher:install', async input => {
      if (busy || state.busy) throw new Error('已有操作正在运行。');
      if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('请在 Windows x64 上安装。');
      const clean = validateSettings({ ...input, apiKey: input?.apiKey || config?.apiKey });
      if (!safeStorage.isEncryptionAvailable()) throw new Error('系统密钥加密不可用，无法安全保存密钥。');
      busy = true;
      notify({ busy: true, ready: false, error: false, message: '正在安装或修复环境…' });
      try {
        const nextEnvironment = await runInstaller(false, clean.registry);
        if (!nextEnvironment.ready) throw new Error('安装后的环境验证未通过。');
        const nextConfig = { ...clean, workDir: state.workDir || app.getPath('home') };
        await saveConfig(nextConfig);
        environment = nextEnvironment;
        config = nextConfig;
        notify({ ready: true, hasKey: true, needsKey: false, workDir: config.workDir, message: '安装完成，点击“进入 Claude 对话”。' });
      } finally { busy = false; notify({ busy: false }); }
      return { state };
    });
    handle('launcher:launch', async () => { await launchClaude(); return {}; });
    window.webContents.once('did-finish-load', initialize);
    window.loadURL(page);
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    // Stop a still-running install and let the app exit, so the updater/installer
    // can replace the executable instead of reporting "cannot be closed".
    if (busy) { terminateInstall(); busy = false; notify({ message: '已停止安装，正在关闭…' }); }
  });
}
