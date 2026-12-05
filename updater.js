'use strict';

const { app, dialog, net } = require('electron');
const { autoUpdater } = require('electron-updater');
const { updateFeed, validateRepo } = require('./core');
const { giteeRepo } = require('./launcher-config.json');

async function getJSON(url) {
  const response = await net.fetch(url, { signal: AbortSignal.timeout(8000),
    headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Gitee 更新查询失败：HTTP ${response.status}`);
  return response.json();
}

/** Updates only the launcher; a network failure must not prevent a Claude session. */
async function checkForUpdate(window, notify) {
  if (!app.isPackaged || !giteeRepo) return false;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.disableDifferentialDownload = true;
  autoUpdater.on('error', error => notify({ message: `更新失败：${error.message}`, error: true }));
  autoUpdater.on('download-progress', progress => notify({ message: `正在下载更新：${Math.floor(progress.percent)}%` }));
  try {
    validateRepo(giteeRepo);
    const release = await getJSON(`https://gitee.com/api/v5/repos/${giteeRepo}/releases/latest`);
    if (release.prerelease || !Number.isSafeInteger(release.id)) return false;
    const assets = await getJSON(`https://gitee.com/api/v5/repos/${giteeRepo}/releases/${release.id}/attach_files`);
    const url = updateFeed(giteeRepo, assets);
    if (!url) return false;
    autoUpdater.setFeedURL({ provider: 'generic', url, channel: 'latest', useMultipleRangeRequest: false });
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
      message: `启动器 ${result.updateInfo.version} 可用，是否下载并安装？`,
      detail: '只更新启动器，不会覆盖 API Key 和工作目录。', buttons: ['更新', '稍后'], defaultId: 0, cancelId: 1
    });
    if (answer.response !== 0) return false;
    notify({ message: '正在下载更新…' });
    await autoUpdater.downloadUpdate();
    const install = await dialog.showMessageBox(window, {
      type: 'info', title: '更新已下载', message: '立即关闭启动器并安装更新？',
      buttons: ['安装', '暂不安装'], defaultId: 0, cancelId: 1
    });
    if (install.response !== 0) return false;
    autoUpdater.quitAndInstall(false, true);
    return true;
  } catch (error) {
    notify({ message: `暂未检查到更新：${error.message}；继续启动 Claude。` });
    return false;
  }
}

module.exports = { checkForUpdate };
