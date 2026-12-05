'use strict';

const path = require('node:path');

/** Validate renderer input before it reaches credential storage or a process. */
function validateSettings(input) {
  if (!input || typeof input !== 'object') throw new Error('请输入安装配置。');
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  if (apiKey.length < 8 || apiKey.length > 512 || /[\s\x00-\x1f\x7f]/.test(apiKey)) {
    throw new Error('API Key 格式无效：请填写密钥，不要包含空白字符。');
  }
  const registry = input.registry || 'https://registry.npmjs.org';
  if (!['https://registry.npmjs.org', 'https://registry.npmmirror.com'].includes(registry)) {
    throw new Error('请选择受支持的 npm 源。');
  }
  return { apiKey, registry };
}

/** Only the final JSON line is authoritative; progress messages are not state. */
function parseEnvironment(output) {
  const lines = output.trim().split(/\r?\n/);
  const state = JSON.parse(lines[lines.length - 1]);
  if (typeof state.ready !== 'boolean') throw new Error('安装脚本返回了无效状态。');
  if (state.ready && (!state.nodeDir || !state.claudePath)) {
    throw new Error('安装脚本未返回可用的程序路径。');
  }
  return state;
}

/** Credentials travel through the child environment, never through command text. */
function launchEnvironment(parent, state, apiKey) {
  const env = { ...parent };
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') || 'Path';
  const oldPath = env[pathKey] || '';
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'path' || /^ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL|MODEL|DEFAULT_.*_MODEL)$/i.test(key) ||
        /^CLAUDE_CODE_(SUBAGENT_MODEL|USE_BEDROCK|USE_VERTEX|USE_FOUNDRY)$/i.test(key) || /^(GITEE_TOKEN|DEEPSEEK_API_KEY)$/i.test(key)) {
      delete env[key];
    }
  }
  env.Path = [state.nodeDir, path.win32.dirname(state.claudePath), oldPath].filter(Boolean).join(';');
  // DeepSeek's Claude Code integration uses bearer auth and explicit model aliases.
  // Replace inherited routing/model settings so subprocesses cannot fall back to Anthropic or a cloud provider.
  env.ANTHROPIC_AUTH_TOKEN = apiKey;
  env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic';
  env.ANTHROPIC_MODEL = 'deepseek-flash[1m]';
  env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'deepseek-flash[1m]';
  env.ANTHROPIC_DEFAULT_SONNET_MODEL = 'deepseek-flash[1m]';
  env.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'deepseek-flash';
  env.CLAUDE_CODE_SUBAGENT_MODEL = 'deepseek-flash';
  env.MY_CLAUDE_COMMAND = state.claudePath;
  return env;
}

function validateRepo(repo) {
  if (!/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error('launcher-config.json 的 giteeRepo 必须是 owner/repo。');
  }
  return repo;
}

/** Restrict update metadata to the configured public Gitee repository. */
function updateFeed(repo, assets) {
  validateRepo(repo);
  if (!Array.isArray(assets)) throw new Error('Gitee 附件列表格式无效。');
  const manifest = assets.find(asset => asset.name === 'latest.yml');
  if (!manifest) return null; // A release being uploaded must not break normal startup.
  function assetURL(asset) {
    const url = new URL(asset.browser_download_url, 'https://gitee.com');
    if (url.protocol !== 'https:' || url.hostname !== 'gitee.com' || url.port || url.username || url.password ||
        !url.pathname.startsWith(`/${repo}/releases/download/`) || url.search || url.hash) {
      throw new Error('Gitee 附件地址不是当前仓库的 HTTPS Release 下载地址。');
    }
    if (decodeURIComponent(url.pathname.split('/').pop()) !== asset.name) {
      throw new Error('Gitee 附件名称与下载地址不一致。');
    }
    return url;
  }
  const url = assetURL(manifest);
  const base = new URL('.', url).href;
  const installers = assets.filter(asset => asset.name.endsWith('-setup.exe'));
  if (!installers.length || installers.some(asset => new URL('.', assetURL(asset)).href !== base)) {
    throw new Error('更新文件未上传完整，或附件不在同一个下载目录。');
  }
  return base;
}

module.exports = { validateSettings, parseEnvironment, launchEnvironment, validateRepo, updateFeed };
