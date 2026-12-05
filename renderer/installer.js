'use strict';

const $ = id => document.getElementById(id);
let currentState = {};
let requestPending = false;

function render(state) {
  currentState = { ...state, log: '' };
  $('status').textContent = state.message;
  $('status').parentElement.classList.toggle('error', !!state.error);
  $('directory').value = state.workDir || '';
  const disabled = !!state.busy || requestPending;
  ['install', 'choose', 'api-key', 'registry'].forEach(id => { $(id).disabled = disabled; });
  $('launch').disabled = disabled || !state.ready;
  $('install').textContent = state.ready ? '保存配置 / 修复环境' : '安装并保存配置';
  $('api-key').placeholder = state.bundledKey ? '已内置 DeepSeek Key；留空使用现有或内置密钥' :
    state.hasKey ? '已安全保存；留空保留现有密钥' : 'DeepSeek API Key';
  if (state.log) {
    $('log').textContent = ($('log').textContent + state.log).slice(-20000);
    $('log').scrollTop = $('log').scrollHeight;
  }
}

async function perform(action) {
  if (requestPending) return;
  requestPending = true;
  render(currentState);
  try {
    const result = await action();
    if (!result.ok) render({ ...currentState, error: true, message: result.error });
    else if (result.state) render(result.state);
    return result;
  } catch (error) { render({ ...currentState, error: true, message: error.message }); }
  finally { requestPending = false; render({ ...currentState, log: '' }); }
}

window.launcher.onStatus(render);
$('installer').addEventListener('submit', async event => {
  event.preventDefault();
  const apiKey = $('api-key').value;
  $('api-key').value = '';
  await perform(() => window.launcher.install({ apiKey, registry: $('registry').value }));
});
$('choose').addEventListener('click', () => perform(() => window.launcher.chooseDirectory()));
$('launch').addEventListener('click', () => perform(() => window.launcher.launch()));
window.launcher.state().then(result => { if (result.ok) render(result.state); });
