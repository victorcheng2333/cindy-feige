(function () {
  'use strict';

  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('grok-build-acp') : null;
  var badge = document.getElementById('status-badge');
  var cliVersion = document.getElementById('cli-version');
  var cliPath = document.getElementById('cli-path');
  var accountInfo = document.getElementById('account-info');
  var modelsCount = document.getElementById('models-count');
  var cliProgressEl = document.getElementById('cli-progress');
  var errorNote = document.getElementById('error-note');
  var btnOpenProviders = document.getElementById('btn-open-providers');
  var btnInstall = document.getElementById('btn-install');
  var btnCheck = document.getElementById('btn-check');
  var btnRefresh = document.getElementById('btn-refresh');
  var customPath = document.getElementById('custom-path');
  var btnSavePath = document.getElementById('btn-save-path');
  var btnClearPath = document.getElementById('btn-clear-path');

  function formatBytes(bytes) {
    if (typeof bytes !== 'number' || !isFinite(bytes)) return '';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function render(snapshot) {
    if (!snapshot) return;
    var res = snapshot.result || {};
    var available = res.available === true;
    badge.textContent = available ? '已就绪' : '未就绪';
    badge.dataset.tone = available ? 'success' : 'error';

    cliVersion.textContent = res.version ? res.version + (res.source ? ' (' + res.source + ')' : '') : '未安装';
    cliPath.textContent = res.path || '—';

    var auth = res.auth;
    if (auth && auth.state === 'signed-in') {
      var idText = (auth.identity && (auth.identity.email || auth.identity.name || auth.identity.detail)) || '已登录';
      accountInfo.textContent = auth.plan ? idText + ' · ' + auth.plan : idText;
    } else if (available) {
      accountInfo.textContent = '未登录（请在模型供应商中登录）';
    } else {
      accountInfo.textContent = '—';
    }

    modelsCount.textContent = Array.isArray(snapshot.models) && snapshot.models.length
      ? snapshot.models.length + ' 个模型'
      : '登录后自动探测';

    var cli = snapshot.cliState || {};
    var needsInstall = !available && res.source !== 'chosen';
    var hasUpdate = available && res.source !== 'chosen' && cli.state === 'newer' && Boolean(cli.latestVersion);
    btnInstall.hidden = !(needsInstall || hasUpdate || cli.busy);
    btnInstall.textContent = cli.busy
      ? '处理中…'
      : (hasUpdate ? '更新到 ' + cli.latestVersion : '安装 2.x CLI');
    btnInstall.disabled = Boolean(cli.busy);
    btnCheck.hidden = !available || res.source === 'chosen';
    btnCheck.disabled = Boolean(cli.busy);
    if (cli.busy) {
      var p = cli.progress || {};
      var detail = p.step ? ('正在 ' + p.step) : '正在处理';
      if (typeof p.loaded === 'number') {
        detail += ' ' + formatBytes(p.loaded) + (typeof p.total === 'number' ? ' / ' + formatBytes(p.total) : '');
      }
      cliProgressEl.textContent = detail;
      cliProgressEl.hidden = false;
    } else if (cli.state === 'newer' && cli.latestVersion) {
      cliProgressEl.textContent = '发现新版本 ' + cli.latestVersion;
      cliProgressEl.hidden = false;
    } else if (cli.state === 'current' && cli.latestVersion) {
      cliProgressEl.textContent = '已是最新版本 ' + cli.latestVersion;
      cliProgressEl.hidden = false;
    } else {
      cliProgressEl.hidden = true;
    }

    var err = snapshot.error || (cli && cli.error) || (!available ? (res.message || res.detail) : '');
    if (err) {
      errorNote.textContent = err;
      errorNote.hidden = false;
    } else {
      errorNote.hidden = true;
    }
  }

  fetch('/harnesses/open-settings', { method: 'GET' })
    .then(function (r) {
      if (r.status === 405) btnOpenProviders.hidden = false;
    })
    .catch(function () {});

  btnOpenProviders.addEventListener('click', function () {
    fetch('/harnesses/open-settings', {
      method: 'POST',
      body: JSON.stringify({ id: 'grok-build' }),
    }).catch(function () {});
  });

  btnInstall.addEventListener('click', function () {
    if (channel) channel.postMessage({ type: 'cli-action', action: 'install' });
  });
  btnCheck.addEventListener('click', function () {
    if (channel) channel.postMessage({ type: 'cli-action', action: 'check' });
  });
  btnRefresh.addEventListener('click', function () {
    if (channel) channel.postMessage({ type: 'refresh' });
  });
  btnSavePath.addEventListener('click', function () {
    var value = customPath.value.trim();
    if (channel && value) channel.postMessage({ type: 'set-cli-path', path: value });
  });
  btnClearPath.addEventListener('click', function () {
    customPath.value = '';
    if (channel) channel.postMessage({ type: 'clear-cli-path' });
  });

  if (channel) {
    channel.onmessage = function (event) {
      var data = event && event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'state') render(data.snapshot);
      if (data.type === 'path-result' && data.result && !data.result.ok) {
        errorNote.textContent = data.result.detail || data.result.error || '路径无效';
        errorNote.hidden = false;
      }
    };
    channel.postMessage({ type: 'get-state' });
  }
})();
