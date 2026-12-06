'use strict';

const $ = id => document.getElementById(id);
let currentState = {};
let requestPending = false;

function keyError(message = '') {
  $('key-error').textContent = message;
  $('key-error').hidden = !message;
  $('api-key').setAttribute('aria-invalid', String(!!message));
}

function render(state) {
  currentState = { ...state, log: '' };
  $('status').textContent = state.message || '';
  $('status').parentElement.classList.toggle('error', !!state.error);
  $('directory').value = state.workDir || '';
  const disabled = !!state.busy || requestPending;
  const editing = !!state.needsKey;
  ['choose', 'request-key', 'api-key', 'open-key-page', 'save-key', 'cancel-key'].forEach(id => {
    $(id).disabled = disabled;
  });
  $('registry').disabled = disabled || editing;
  $('install').disabled = disabled || editing || !state.hasKey;
  $('launch').disabled = disabled || editing || !state.hasKey || !state.ready;
  $('install').textContent = state.ready ? '保存配置 / 修复环境' : '安装并保存配置';
  $('key-status').textContent = state.hasKey ? '已在本机加密保存' : '尚未设置密钥';
  $('request-key').textContent = state.hasKey ? '更改密钥' : '设置密钥';
  if (editing && !$('key-dialog').open) {
    keyError();
    $('key-dialog').showModal();
    $('api-key').focus();
  } else if (!editing) {
    $('api-key').value = '';
    keyError();
    if ($('key-dialog').open) $('key-dialog').close();
  }
  if (state.log) {
    $('log').textContent = ($('log').textContent + state.log).slice(-20000);
    $('log').scrollTop = $('log').scrollHeight;
  }
}

async function perform(action, savingKey = false) {
  if (requestPending || currentState.busy) return;
  requestPending = true;
  render(currentState);
  try {
    const result = await action();
    if (savingKey && !result.ok) {
      // Validation failures may contain the submitted secret; never display their payload.
      keyError('密钥未保存。请检查密钥格式或本机加密存储后重试。');
    } else if (!result.ok) {
      const message = result.error || result.state?.message || '操作失败，请重试。';
      if (currentState.needsKey) keyError(message);
      else render({ ...currentState, error: true, message });
    } else if (result.state) render(result.state);
    return result;
  } catch (error) {
    if (savingKey) keyError('密钥未保存。请重试。');
    else if (currentState.needsKey) keyError('操作失败，请重试。');
    else render({ ...currentState, error: true, message: error.message });
  } finally {
    requestPending = false;
    render(currentState);
    if ($('key-dialog').open && !$('api-key').disabled) $('api-key').focus();
  }
}

window.launcher.onStatus(render);
$('installer').addEventListener('submit', event => {
  event.preventDefault();
  if (!currentState.hasKey || currentState.needsKey) return;
  return perform(() => window.launcher.install({ registry: $('registry').value }));
});
$('choose').addEventListener('click', () => perform(() => window.launcher.chooseDirectory()));
$('launch').addEventListener('click', () => {
  if (!currentState.hasKey || currentState.needsKey || !currentState.ready) return;
  return perform(() => window.launcher.launch());
});
$('request-key').addEventListener('click', () => perform(() => window.launcher.requestKey()));
$('open-key-page').addEventListener('click', () => perform(() => window.launcher.openKeyPage()));
$('key-form').addEventListener('submit', event => {
  event.preventDefault();
  if (requestPending || currentState.busy || !currentState.needsKey) return;
  const apiKey = $('api-key').value;
  $('api-key').value = '';
  keyError();
  return perform(() => window.launcher.saveKey(apiKey), true);
});
function cancelKey(event) {
  // Prevent the native Escape close until main confirms cancellation of key entry.
  event.preventDefault();
  $('api-key').value = '';
  if (!currentState.needsKey) return;
  return perform(() => window.launcher.cancelKey());
}
$('cancel-key').addEventListener('click', cancelKey);
$('key-dialog').addEventListener('cancel', cancelKey);
perform(() => window.launcher.state());
