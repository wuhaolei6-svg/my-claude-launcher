'use strict';

const { app, dialog, net } = require('electron');
const { autoUpdater } = require('electron-updater');
const { Provider, parseUpdateInfo, getFileList } = require('electron-updater/out/providers/Provider');
const { updateFeed, validateRepo } = require('./core');
const { giteeRepo } = require('./launcher-config.json');

async function getResponse(url, accept) {
  const response = await net.fetch(url, { signal: AbortSignal.timeout(8000),
    headers: { Accept: accept } });
  if (!response.ok) throw new Error(`Gitee 更新查询失败：HTTP ${response.status}`);
  return response;
}

async function getJSON(url) {
  return (await getResponse(url, 'application/json')).json();
}

function apiURL(repo, path, token) {
  const url = new URL(`https://gitee.com/api/v5/repos/${validateRepo(repo)}/releases/${path}`);
  if (token) url.searchParams.set('access_token', token);
  return url.href;
}

function validID(id) {
  return Number.isSafeInteger(id) && id > 0;
}

function validFilename(name) {
  return typeof name === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_. -]*$/.test(name) && !name.includes('..');
}

/** Use attachment IDs: private Gitee browser download URLs reject authentication. */
class GiteeProvider extends Provider {
  constructor(options, updater, runtimeOptions) {
    super({ ...runtimeOptions, isUseMultipleRangeRequest: false });
    this.options = options;
  }

  attachmentURL(name) {
    const { repo, releaseID, assets, token } = this.options;
    const matches = assets.filter(asset => asset.name === name);
    if (!validFilename(name) || matches.length !== 1 || !validID(matches[0].id)) {
      throw new Error('更新附件名称或 ID 无效，或文件未上传完整。');
    }
    return new URL(apiURL(repo, `${releaseID}/attach_files/${matches[0].id}/download`, token));
  }

  async getLatestVersion() {
    const url = this.attachmentURL('latest.yml');
    const raw = await (await getResponse(url.href, 'application/octet-stream')).text();
    // Do not put credentials into parser diagnostics; checksum data remains untouched.
    const info = parseUpdateInfo(raw, 'latest.yml', 'Gitee API attachment');
    this.resolveFiles(info); // Reject incomplete/untrusted manifests before offering an update.
    return info;
  }

  resolveFiles(info) {
    if (!info || typeof info !== 'object' || info.packages ||
        (info.path != null && !validFilename(info.path))) {
      throw new Error('更新清单无效，不支持外部地址或 Web 安装包。');
    }
    const files = getFileList(info).map(file => {
      const url = this.attachmentURL(file.url);
      if (typeof file.sha512 !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512)) {
        throw new Error('更新文件缺少有效的 SHA512 校验值。');
      }
      return { url, info: file };
    });
    const installers = files.filter(file => file.info.url.endsWith('-setup.exe'));
    if (!installers.length) throw new Error('更新安装包未上传完整。');
    // API paths end in /download, so NSIS falls back to the first resolved file.
    return installers;
  }
}

/** Updates only the launcher; a network failure must not prevent a Claude session. */
async function checkForUpdate(window, notify, giteeToken = '') {
  if (!app.isPackaged || !giteeRepo) return false;
  const secretURL = new URL('https://gitee.com');
  secretURL.searchParams.set('access_token', giteeToken);
  const secrets = [encodeURIComponent(giteeToken), secretURL.search.slice('?access_token='.length), giteeToken];
  const redact = message => {
    let text = String(message);
    for (const secret of secrets) {
      if (secret) text = text.split(secret).join('[REDACTED]');
    }
    return text;
  };
  const report = update => notify({ ...update, message: redact(update.message) });
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.disableDifferentialDownload = true;
  // Updater diagnostics contain full download URLs, including query credentials.
  autoUpdater.logger = { info() {}, warn() {}, error() {}, debug() {} };
  autoUpdater.on('error', error => report({ message: `更新失败：${error.message}`, error: true }));
  autoUpdater.on('download-progress', progress => report({ message: `正在下载更新：${Math.floor(progress.percent)}%` }));
  try {
    validateRepo(giteeRepo);
    const release = await getJSON(apiURL(giteeRepo, 'latest', giteeToken));
    if (release.prerelease || !validID(release.id)) return false;
    const assets = await getJSON(apiURL(giteeRepo, `${release.id}/attach_files`, giteeToken));
    const url = updateFeed(giteeRepo, assets); // Validate attachment metadata against the trusted repository.
    if (!url) return false;
    autoUpdater.setFeedURL(giteeToken
      ? { provider: 'custom', updateProvider: GiteeProvider, repo: giteeRepo,
        releaseID: release.id, assets, token: giteeToken }
      : { provider: 'generic', url, channel: 'latest', useMultipleRangeRequest: false });
    // Stop waiting after eight seconds. autoDownload=false keeps a late response side-effect free.
    let timer;
    let result;
    try {
      result = await Promise.race([
        autoUpdater.checkForUpdates(),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('更新检查超时')), 8000); })
      ]);
    } finally { clearTimeout(timer); }
    if (!result || !result.isUpdateAvailable) return false;
    const answer = await dialog.showMessageBox(window, {
      type: 'info', title: '发现新版本',
      message: redact(`启动器 ${result.updateInfo.version} 可用，是否下载并安装？`),
      detail: '只更新启动器，不会覆盖 API Key 和工作目录。', buttons: ['更新', '稍后'], defaultId: 0, cancelId: 1
    });
    if (answer.response !== 0) return false;
    report({ message: '正在下载更新…' });
    await autoUpdater.downloadUpdate();
    const install = await dialog.showMessageBox(window, {
      type: 'info', title: '更新已下载', message: '立即关闭启动器并安装更新？',
      buttons: ['安装', '暂不安装'], defaultId: 0, cancelId: 1
    });
    if (install.response !== 0) return false;
    autoUpdater.quitAndInstall(false, true);
    return true;
  } catch (error) {
    report({ message: `暂未检查到更新：${error.message}；继续启动 Claude。` });
    return false;
  }
}

module.exports = { checkForUpdate };
