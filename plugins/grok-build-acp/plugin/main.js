(function () {
  'use strict';

  var CHANNEL_NAME = 'grok-build-acp';
  var HARNESS_ID = 'grok-build';
  var DETECT_TIMEOUT_MS = 20000;
  var MODELS_TIMEOUT_MS = 35000;
  var CLI_INSTALL_TIMEOUT_MS = 60000;
  var CLI_INSTALL_MAX_TOTAL_MS = 840000;
  var LOCALES = ['zh-CN', 'en'];
  var ACCOUNT_METHOD_LABELS = {
    'zh-CN': 'Grok 浏览器登录',
    en: 'Sign in with Grok',
  };

  var locale = 'en';
  var lastResult = null;
  var lastPublish = null;
  var lastError = null;
  var lastModels = null;
  var lastModes = null;
  var lastDefaultMode = null;
  var lastCheckedAt = 0;
  var lastLoginUrl = null;
  var inflightDetect = null;
  var inflightModels = null;
  var cliState = { busy: false, state: 'unknown', version: null, latestVersion: null, error: null, progress: null };
  var autoInstallAttempted = false;
  var channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;

  function shortString(value, max) {
    return typeof value === 'string' && value ? value.slice(0, max) : undefined;
  }

  function pickLocale(context) {
    var value = context && (context.uiLocale || context.locale);
    if (typeof value === 'string' && value.indexOf('zh') === 0) return 'zh-CN';
    return LOCALES.indexOf(value) !== -1 ? value : 'en';
  }

  function refreshLocale() {
    if (typeof cindy === 'undefined' || !cindy || typeof cindy.request !== 'function') return Promise.resolve();
    return Promise.resolve()
      .then(function () { return cindy.request({ kind: 'app-context' }); })
      .then(function (response) {
        if (response && response.ok && response.context) locale = pickLocale(response.context);
      })
      .catch(function () {});
  }

  function harnessEntry(result) {
    var available = Boolean(result && result.available === true);
    var entry = { id: HARNESS_ID, available: available };
    if (available) {
      entry.reportsUsage = true;
      entry.remoteWorkspace = true;
      entry.accounts = {
        methods: [{
          id: 'grok-build-browser',
          label: ACCOUNT_METHOD_LABELS[locale] || ACCOUNT_METHOD_LABELS.en,
          kind: 'browser',
        }],
      };
      if (lastModels && lastModels.length) entry.models = lastModels;
      if (lastModes && lastModes.length) {
        entry.modes = lastModes;
        if (lastDefaultMode) entry.defaultMode = lastDefaultMode;
      }
    } else {
      entry.reason = result && result.reason === 'not-runnable' ? 'not-runnable' : 'not-installed';
      var messages = (result && result.messages) || {};
      var message = shortString(messages[locale], 200) || shortString(messages.en, 200) || shortString(result && result.message, 200);
      if (message) entry.message = message;
    }
    var version = shortString(result && result.version, 64);
    if (version) entry.version = version;
    return entry;
  }

  function publish(result) {
    return fetch('/harnesses', {
      method: 'PUT',
      body: JSON.stringify({ harnesses: [harnessEntry(result)] }),
    }).then(function (response) {
      if (response.ok) return { status: 'published' };
      if (response.status === 404 || response.status === 405 || response.status === 501) {
        return { status: 'unsupported', httpStatus: response.status };
      }
      if (response.status === 403) return { status: 'not-enabled', httpStatus: 403 };
      return { status: 'failed', httpStatus: response.status };
    }, function () {
      return { status: 'failed' };
    });
  }

  function snapshot() {
    return {
      ok: lastError === null && lastResult !== null,
      result: lastResult,
      models: lastModels,
      modes: lastModes,
      defaultMode: lastDefaultMode,
      publish: lastPublish,
      error: lastError,
      checkedAt: lastCheckedAt,
      cliState: cliState,
      loginUrl: lastLoginUrl,
      locale: locale,
    };
  }

  function broadcast() {
    if (!channel) return;
    try { channel.postMessage({ type: 'state', snapshot: snapshot() }); } catch {}
  }

  function callNode(method, params, timeoutMs, maxTotalMs) {
    var req = {
      method: method,
      params: params || {},
      timeoutMs: timeoutMs || DETECT_TIMEOUT_MS,
    };
    if (typeof maxTotalMs === 'number') req.maxTotalMs = maxTotalMs;
    return cindy.node.request(req).then(function (response) {
      if (response && response.ok === true) return response.result;
      var msg = response && response.error && (response.error.message || response.error);
      throw new Error(msg ? String(msg) : 'Node worker request failed: ' + method);
    });
  }

  function probeModels(force) {
    if (inflightModels) return inflightModels;
    inflightModels = callNode('listModels', { force: Boolean(force) }, MODELS_TIMEOUT_MS)
      .then(function (res) {
        if (res && res.supported && Array.isArray(res.models) && res.models.length) {
          lastModels = res.models;
          if (Array.isArray(res.modes) && res.modes.length) lastModes = res.modes;
          if (res.defaultMode) lastDefaultMode = res.defaultMode;
        }
        return res;
      })
      .catch(function () { return null; })
      .then(function (res) {
        inflightModels = null;
        return res;
      });
    return inflightModels;
  }

  function detectAndPublish(options) {
    if (inflightDetect) return inflightDetect;
    var forceModels = Boolean(options && options.forceModels);
    inflightDetect = refreshLocale()
      .then(function () { return callNode('detect', { locale: locale }, DETECT_TIMEOUT_MS); })
      .then(function (result) {
        lastResult = result;
        lastError = null;
        lastCheckedAt = Date.now();
        if (result && result.available && result.auth && result.auth.state === 'signed-in') {
          return probeModels(forceModels).then(function () { return result; });
        }
        return result;
      })
      .then(function (result) {
        return publish(result).then(function (pub) {
          lastPublish = pub;
          broadcast();
          if (result && !result.available && result.reason === 'not-installed' && result.source !== 'chosen' && !autoInstallAttempted) {
            autoInstallAttempted = true;
            runCliMaintenance('install');
          }
          return snapshot();
        });
      })
      .catch(function (error) {
        lastError = String((error && error.message) || error).slice(0, 300);
        lastCheckedAt = Date.now();
        broadcast();
        return snapshot();
      })
      .then(function (state) {
        inflightDetect = null;
        return state;
      });
    return inflightDetect;
  }

  function runCliMaintenance(action) {
    if (cliState.busy) return Promise.resolve(cliState);
    cliState = Object.assign({}, cliState, { busy: true, error: null, progress: null });
    broadcast();
    var timeoutMs = action === 'check' ? 25000 : CLI_INSTALL_TIMEOUT_MS;
    var maxTotalMs = action === 'check' ? undefined : CLI_INSTALL_MAX_TOTAL_MS;
    return callNode('cliMaintenance', { action: action }, timeoutMs, maxTotalMs)
      .then(function (res) {
        cliState = {
          busy: false,
          state: (res && res.state) || (res && res.error ? 'error' : 'unknown'),
          version: (res && res.version) || (lastResult && lastResult.version) || null,
          latestVersion: (res && res.latestVersion) || null,
          error: (res && (res.message || res.error)) || null,
          progress: null,
        };
        broadcast();
        if (action === 'install' || action === 'update') {
          return detectAndPublish({ forceModels: true }).then(function () { return cliState; });
        }
        return cliState;
      })
      .catch(function (error) {
        cliState = Object.assign({}, cliState, {
          busy: false,
          state: 'error',
          error: String((error && error.message) || error).slice(0, 240),
        });
        broadcast();
        return cliState;
      });
  }

  if (typeof cindy !== 'undefined' && cindy && typeof cindy.onHostMessage === 'function') {
    cindy.onHostMessage(function (message) {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'event' && message.name === 'node-notification') {
        if (message.method === 'cli-progress' && message.params && Array.isArray(message.params.events)) {
          var last = message.params.events[message.params.events.length - 1];
          if (last) {
            cliState = Object.assign({}, cliState, { progress: last });
            broadcast();
          }
        } else if (message.method === 'login-url' && message.params && message.params.url) {
          lastLoginUrl = message.params.url;
          broadcast();
        } else if (message.method === 'account-ready') {
          lastLoginUrl = null;
          detectAndPublish({ forceModels: true });
        }
        return;
      }
      if (message.type === 'harnesses-refresh-requested') {
        detectAndPublish({ forceModels: true });
        return;
      }
      if (message.type === 'host-context-changed' && message.context) {
        var next = pickLocale(message.context);
        if (next !== locale) {
          locale = next;
          if (lastResult) publish(lastResult).then(function (pub) { lastPublish = pub; broadcast(); });
        }
      }
    });
  }

  if (channel) {
    channel.onmessage = function (event) {
      var data = event && event.data;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'get-state') {
        broadcast();
      } else if (data.type === 'refresh') {
        detectAndPublish({ forceModels: true });
      } else if (data.type === 'cli-action' && typeof data.action === 'string') {
        runCliMaintenance(data.action);
      } else if (data.type === 'set-cli-path') {
        callNode('setCliPath', { path: data.path }, 20000).then(function (res) {
          channel.postMessage({ type: 'path-result', result: res });
          detectAndPublish({ forceModels: true });
        });
      } else if (data.type === 'clear-cli-path') {
        callNode('clearCliPath', {}, 15000).then(function (res) {
          channel.postMessage({ type: 'path-result', result: res });
          detectAndPublish({ forceModels: true });
        });
      }
    };
  }

  detectAndPublish({ forceModels: false });
})();
