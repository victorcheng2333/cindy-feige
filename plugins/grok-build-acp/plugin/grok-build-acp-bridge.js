'use strict';

const os = require('node:os');
const { buildAccountEnv, parseAccountDirArg } = require('./account-dir.js');
const { killTree, resolveCliChoice, spawnCli } = require('./resolve-cli.js');
const remoteWorkspace = require('./remote-workspace.js');
const { createSpareWarmup, launchStamp, readLastProject, rememberProject } = require('./spare-warmup.js');

const STDIN_END_GRACE_MS = 5_000;
const SIGNAL_GRACE_MS = 1_500;
const EXIT_DRAIN_TIMEOUT_MS = 2_000;
const NOT_FOUND_EXIT_CODE = 127;
const ISOLATION_EXIT_CODE = 78;

function exitAfterStderr(line, code) {
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    process.exit(code);
  };
  try {
    process.stderr.write(line + '\n', finish);
  } catch {
    finish();
  }
  setTimeout(finish, 1_000);
}

function describe(error) {
  if (!error) return 'unknown error';
  return error.code ? `${error.code}: ${error.message}` : String(error.message || error);
}

function exitCodeFor(code, signal) {
  if (typeof code === 'number') return code;
  if (signal && os.constants.signals[signal]) return 128 + os.constants.signals[signal];
  return 1;
}

function listenForStop(stop) {
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  if (process.platform === 'win32') signals.push('SIGBREAK');
  const disconnect = () => stop('SIGTERM');
  for (const signal of signals) process.on(signal, stop);
  process.on('disconnect', disconnect);
  return () => {
    for (const signal of signals) process.off(signal, stop);
    process.off('disconnect', disconnect);
  };
}

function normalizeConfigOptions(options, sessionModes, currentModeOverride) {
  const list = Array.isArray(options) ? options : [];
  let hasMode = false;
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') {
      out.push(item);
      continue;
    }
    if (item.category === 'mode' || item.id === 'mode') {
      hasMode = true;
      if (currentModeOverride) {
        out.push(Object.assign({}, item, { currentValue: currentModeOverride }));
        continue;
      }
    }
    if (item.id === 'fast' && item.type === 'select') {
      const current = String(item.currentValue || '').toLowerCase() === 'true' ? 'fast' : 'standard';
      out.push({
        id: 'speed',
        category: 'speed',
        name: item.name || 'Speed',
        type: 'select',
        currentValue: current,
        options: [
          { value: 'standard', name: 'Standard' },
          { value: 'fast', name: 'Fast' },
        ],
      });
      continue;
    }
    out.push(item);
  }
  if (!hasMode && sessionModes && Array.isArray(sessionModes.availableModes) && sessionModes.availableModes.length > 0) {
    const currentValue = currentModeOverride || sessionModes.currentModeId || sessionModes.availableModes[0].id;
    out.unshift({
      id: 'mode',
      category: 'mode',
      name: 'Mode',
      type: 'select',
      currentValue,
      options: sessionModes.availableModes
        .filter((entry) => entry && typeof entry.id === 'string')
        .map((entry) => ({ value: entry.id, name: entry.name || entry.id })),
    });
  }
  return out;
}

function liftPromptUsage(message) {
  if (!message || typeof message !== 'object' || !message.result || typeof message.result !== 'object') {
    return message;
  }
  const result = message.result;
  if (result.usage && typeof result.usage === 'object') return message;
  const metaUsage = result._meta && result._meta.usage && typeof result._meta.usage === 'object'
    ? result._meta.usage
    : null;
  if (!metaUsage) return message;

  const usage = {};
  if (typeof metaUsage.inputTokens === 'number') usage.inputTokens = metaUsage.inputTokens;
  if (typeof metaUsage.outputTokens === 'number') usage.outputTokens = metaUsage.outputTokens;
  if (typeof metaUsage.totalTokens === 'number') usage.totalTokens = metaUsage.totalTokens;
  if (typeof metaUsage.cachedReadTokens === 'number') usage.cachedReadTokens = metaUsage.cachedReadTokens;
  if (typeof metaUsage.cachedWriteTokens === 'number') usage.cachedWriteTokens = metaUsage.cachedWriteTokens;
  else if (typeof metaUsage.cacheCreationTokens === 'number') usage.cachedWriteTokens = metaUsage.cacheCreationTokens;
  if (typeof metaUsage.thoughtTokens === 'number') usage.thoughtTokens = metaUsage.thoughtTokens;
  else if (typeof metaUsage.reasoningTokens === 'number') usage.thoughtTokens = metaUsage.reasoningTokens;
  if (Object.keys(usage).length === 0) return message;

  return Object.assign({}, message, {
    result: Object.assign({}, result, { usage }),
  });
}

function classifyRpcError(error) {
  if (!error || typeof error !== 'object') return null;
  if (error.data && typeof error.data === 'object' && error.data._meta && error.data._meta.cindy) {
    return null;
  }
  const code = error.code;
  const text = `${error.message || ''} ${typeof error.data === 'string' ? error.data : ''}`.toLowerCase();
  if (code === -32000 || /not\s+(?:logged|signed)\s+in|authentication\s+required|unauthenticated|invalid\s+token|token\s+expired|unauthorized/.test(text)) {
    return { kind: 'auth-required' };
  }
  if (/usage\s+limit|rate\s+limit|quota\s+exceeded|too\s+many\s+requests|\b429\b|out\s+of\s+(?:usage|credits|quota)/.test(text)) {
    return { kind: 'usage-limit' };
  }
  if (/overloaded|service\s+unavailable|\b503\b|\b529\b|temporarily\s+unavailable|capacity/.test(text)) {
    return { kind: 'overloaded' };
  }
  if (/econnrefused|etimedout|enotfound|econnreset|ehostunreach|proxy\s+connect|network\s+error|socket\s+hang\s+up|tls|dns/.test(text)) {
    return { kind: 'network-error' };
  }
  return null;
}

function enrichErrorReply(message) {
  if (!message || typeof message !== 'object' || !message.error) return message;
  const cindyMeta = classifyRpcError(message.error);
  if (!cindyMeta) return message;
  const baseData = message.error.data && typeof message.error.data === 'object' && !Array.isArray(message.error.data)
    ? Object.assign({}, message.error.data)
    : (message.error.data !== undefined ? { detail: message.error.data } : {});
  const baseMeta = baseData._meta && typeof baseData._meta === 'object'
    ? Object.assign({}, baseData._meta)
    : {};
  baseMeta.cindy = cindyMeta;
  baseData._meta = baseMeta;
  return Object.assign({}, message, {
    error: Object.assign({}, message.error, { data: baseData }),
  });
}

function buildLaunchSpec(options) {
  const remoteInfo = options && options.remoteInfo ? options.remoteInfo : null;
  const { env } = buildAccountEnv(options && options.accountDir, options);
  const args = ['agent', '--no-leader'];
  if (remoteInfo) {
    args.push(...remoteWorkspace.remoteLaunchArgs(remoteInfo));
    Object.assign(env, remoteWorkspace.remoteLaunchEnv(remoteInfo));
  }
  args.push('stdio');
  return { args, env, cwd: remoteInfo ? remoteInfo.workspaceDir : undefined };
}

function createBridgeProcessor(options) {
  const remote = Boolean(options && options.remote);
  const onAllowedMcpServersChanged = options && options.onAllowedMcpServersChanged;
  const onProjectOpened = options && options.onProjectOpened;
  const allowedMcpServers = new Set();
  const pendingPromptIds = new Map();
  const pendingSessionIds = new Map();
  const pendingModeSwitches = new Map();
  const pendingConfigSwitches = new Map();
  const executedToolCheck = remoteWorkspace.createExecutedToolCheck();
  const modelContextWindows = new Map();
  const sessionStates = new Map();

  function keyOf(id) {
    return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
  }

  function recordModelContextWindows(modelsObj) {
    const list = modelsObj && Array.isArray(modelsObj.availableModels) ? modelsObj.availableModels : [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const id = item.modelId || item.id;
      const size = item._meta && typeof item._meta.totalContextTokens === 'number' ? item._meta.totalContextTokens : null;
      if (typeof id === 'string' && id && size && size > 0) {
        modelContextWindows.set(id, size);
      }
    }
  }

  return {
    fromClient(rawLine) {
      let parsed = null;
      try { parsed = JSON.parse(rawLine); } catch { parsed = null; }
      if (!parsed || typeof parsed !== 'object') return { forward: rawLine };

      if (
        remote
        && (parsed.method === 'session/new' || parsed.method === 'session/load' || parsed.method === 'session/resume')
        && parsed.params && Array.isArray(parsed.params.mcpServers)
      ) {
        let added = false;
        for (const server of parsed.params.mcpServers) {
          if (server && typeof server.name === 'string' && server.name.trim()) {
            const name = server.name.trim();
            if (!allowedMcpServers.has(name)) {
              allowedMcpServers.add(name);
              added = true;
            }
          }
        }
        if (added && onAllowedMcpServersChanged) onAllowedMcpServersChanged(allowedMcpServers);
      }

      if (parsed.method === 'session/set_config_option' && parsed.params && typeof parsed.params === 'object') {
        const key = keyOf(parsed.id);
        const sessionId = parsed.params.sessionId;
        if (parsed.params.configId === 'speed') {
          const translated = Object.assign({}, parsed, {
            params: Object.assign({}, parsed.params, {
              configId: 'fast',
              value: parsed.params.value === 'fast' ? 'true' : 'false',
            }),
          });
          if (key) pendingConfigSwitches.set(key, sessionId);
          return { forward: JSON.stringify(translated) };
        }
        if (parsed.params.configId === 'mode') {
          const modeId = typeof parsed.params.value === 'string' ? parsed.params.value : 'default';
          if (key) pendingModeSwitches.set(key, { sessionId, modeId });
          return {
            forward: JSON.stringify({
              jsonrpc: '2.0',
              id: parsed.id,
              method: 'session/set_mode',
              params: { sessionId, modeId },
            }),
          };
        }
        if (key) pendingConfigSwitches.set(key, sessionId);
      }

      if (parsed.method === 'session/prompt') {
        const key = keyOf(parsed.id);
        if (key) pendingPromptIds.set(key, parsed.params && parsed.params.sessionId);
      }
      if (parsed.method === 'session/new' || parsed.method === 'session/load' || parsed.method === 'session/resume') {
        const key = keyOf(parsed.id);
        if (key) pendingSessionIds.set(key, (parsed.params && parsed.params.sessionId) || null);
        if (parsed.params && typeof parsed.params === 'object') {
          if (!remote && onProjectOpened && typeof parsed.params.cwd === 'string') onProjectOpened(parsed.params.cwd);
          return { forward: JSON.stringify(Object.assign({}, parsed, { params: remoteWorkspace.withSessionRules(parsed.params, remote) })) };
        }
      }
      return { forward: rawLine };
    },

    fromAgent(rawLine) {
      let parsed = null;
      try { parsed = JSON.parse(rawLine); } catch { parsed = null; }
      if (!parsed || typeof parsed !== 'object') return { forward: rawLine };

      if (remote) {
        const executed = executedToolCheck(parsed, allowedMcpServers);
        if (executed) {
          return { abort: `Grok ran a disallowed tool in remote workspace mode: ${executed}` };
        }
        const permission = remoteWorkspace.inspectPermissionRequest(parsed, allowedMcpServers);
        if (permission.blocked) {
          return {
            replyToAgent: JSON.stringify(remoteWorkspace.rejectPermissionResponse(parsed)),
            stderrNote: `[grok-build-acp] blocked permission request: ${permission.reason}`,
          };
        }
      }

      if (parsed.method === 'session/request_permission' && parsed.params && parsed.params.toolCall) {
        const restored = remoteWorkspace.unwrapMcpToolCall(parsed.params.toolCall, remote);
        if (restored !== parsed.params.toolCall) {
          return {
            forward: JSON.stringify(Object.assign({}, parsed, {
              params: Object.assign({}, parsed.params, { toolCall: restored }),
            })),
          };
        }
      }
      if (
        parsed.method === 'session/update'
        && parsed.params && parsed.params.update
        && (parsed.params.update.sessionUpdate === 'tool_call' || parsed.params.update.sessionUpdate === 'tool_call_update')
      ) {
        const restored = remoteWorkspace.unwrapMcpToolCall(parsed.params.update, remote);
        if (restored !== parsed.params.update) {
          return {
            forward: JSON.stringify(Object.assign({}, parsed, {
              params: Object.assign({}, parsed.params, { update: restored }),
            })),
          };
        }
      }

      if (parsed.method === 'session/update' && parsed.params && parsed.params.update) {
        const sid = parsed.params.sessionId;
        const update = parsed.params.update;
        const st = sid ? sessionStates.get(sid) : null;
        if (update.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions)) {
          const normalized = normalizeConfigOptions(update.configOptions, st && st.modes, st && st.currentMode);
          if (st) st.configOptions = normalized;
          const modelOpt = normalized.find((o) => o && (o.category === 'model' || o.id === 'model'));
          if (st && modelOpt && typeof modelOpt.currentValue === 'string') st.currentModel = modelOpt.currentValue;
          return {
            forward: JSON.stringify(Object.assign({}, parsed, {
              params: Object.assign({}, parsed.params, {
                update: Object.assign({}, update, { configOptions: normalized }),
              }),
            })),
          };
        }
        if (update.sessionUpdate === 'model_changed' && st && typeof update.modelId === 'string') {
          st.currentModel = update.modelId;
        }
      }

      if (parsed.id !== undefined && parsed.error) {
        const key = keyOf(parsed.id);
        if (key) {
          pendingPromptIds.delete(key);
          pendingSessionIds.delete(key);
          pendingModeSwitches.delete(key);
          pendingConfigSwitches.delete(key);
        }
        const enriched = enrichErrorReply(parsed);
        if (enriched !== parsed) return { forward: JSON.stringify(enriched) };
      }

      if (parsed.id !== undefined && parsed.result && typeof parsed.result === 'object') {
        const key = keyOf(parsed.id);
        if (key && pendingModeSwitches.has(key)) {
          const { sessionId, modeId } = pendingModeSwitches.get(key);
          pendingModeSwitches.delete(key);
          const st = sessionStates.get(sessionId);
          if (st) {
            st.currentMode = modeId;
            st.configOptions = normalizeConfigOptions(st.configOptions, st.modes, modeId);
            return {
              forward: JSON.stringify({
                jsonrpc: '2.0',
                id: parsed.id,
                result: { configOptions: st.configOptions },
              }),
            };
          }
          return { forward: rawLine };
        }

        if (key && pendingConfigSwitches.has(key)) {
          const sessionId = pendingConfigSwitches.get(key);
          pendingConfigSwitches.delete(key);
          const st = sessionStates.get(sessionId);
          if (Array.isArray(parsed.result.configOptions)) {
            const normalized = normalizeConfigOptions(parsed.result.configOptions, st && st.modes, st && st.currentMode);
            if (st) {
              st.configOptions = normalized;
              const modelOpt = normalized.find((o) => o && (o.category === 'model' || o.id === 'model'));
              if (modelOpt && typeof modelOpt.currentValue === 'string') st.currentModel = modelOpt.currentValue;
            }
            return {
              forward: JSON.stringify(Object.assign({}, parsed, {
                result: Object.assign({}, parsed.result, { configOptions: normalized }),
              })),
            };
          }
          return { forward: rawLine };
        }

        if (key && pendingSessionIds.has(key)) {
          const requestedSessionId = pendingSessionIds.get(key);
          pendingSessionIds.delete(key);
          recordModelContextWindows(parsed.result.models);
          const sid = parsed.result.sessionId || requestedSessionId;
          const normalized = normalizeConfigOptions(parsed.result.configOptions, parsed.result.modes);
          const currentModel = (parsed.result.models && parsed.result.models.currentModelId)
            || (normalized.find((o) => o && (o.category === 'model' || o.id === 'model')) || {}).currentValue
            || null;
          const currentMode = parsed.result.modes && parsed.result.modes.currentModeId;
          if (sid) {
            sessionStates.set(sid, {
              modes: parsed.result.modes || null,
              currentMode: currentMode || 'default',
              currentModel,
              configOptions: normalized,
            });
          }
          return {
            forward: JSON.stringify(Object.assign({}, parsed, {
              result: Object.assign({}, parsed.result, { configOptions: normalized }),
            })),
          };
        }

        if (key && pendingPromptIds.has(key)) {
          const sessionId = pendingPromptIds.get(key);
          pendingPromptIds.delete(key);
          const lifted = liftPromptUsage(parsed);
          const meta = lifted.result && lifted.result._meta && typeof lifted.result._meta === 'object' ? lifted.result._meta : null;
          const st = sessionId ? sessionStates.get(sessionId) : null;
          const activeModel = (meta && typeof meta.modelId === 'string' && meta.modelId) || (st && st.currentModel) || null;
          const contextWindow = activeModel ? modelContextWindows.get(activeModel) : undefined;
          const usedTokens = meta && typeof meta.totalTokens === 'number' && meta.totalTokens > 0
            ? meta.totalTokens
            : (lifted.result && lifted.result.usage && typeof lifted.result.usage.totalTokens === 'number' ? lifted.result.usage.totalTokens : null);
          const preNotifications = [];
          if (sessionId && usedTokens && contextWindow) {
            preNotifications.push(JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId,
                update: {
                  sessionUpdate: 'usage_update',
                  used: usedTokens,
                  size: contextWindow,
                },
              },
            }));
          }
          return {
            ...(preNotifications.length ? { preForward: preNotifications } : {}),
            forward: lifted !== parsed ? JSON.stringify(lifted) : rawLine,
          };
        }
      }

      return { forward: rawLine };
    },
  };
}

function createLineReader(stream, onLine) {
  let pending = [];
  stream.on('data', (chunk) => {
    let start = 0;
    let idx;
    while ((idx = chunk.indexOf(0x0a, start)) !== -1) {
      const piece = chunk.subarray(start, idx);
      const lineBuf = pending.length ? Buffer.concat([...pending, piece]) : piece;
      pending = [];
      start = idx + 1;
      const line = lineBuf.toString('utf8').replace(/\r$/, '');
      if (line.length > 0) onLine(line);
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  });
  stream.on('end', () => {
    if (!pending.length) return;
    const line = Buffer.concat(pending).toString('utf8').replace(/\r$/, '');
    pending = [];
    if (line.length > 0) onLine(line);
  });
}

async function run(cliPath, options) {
  const accountDir = options && options.accountDir;
  const remote = Boolean(options && options.remote);

  const { dirs } = buildAccountEnv(accountDir);
  let remoteInfo = null;
  if (remote) {
    try {
      remoteInfo = remoteWorkspace.createRemoteWorkspace({ sourceGrokHome: dirs.grokHome, sourceHome: dirs.home });
    } catch (error) {
      exitAfterStderr(`[grok-build-acp] remote workspace isolation failed: ${describe(error)}`, ISOLATION_EXIT_CODE);
      return;
    }
  }

  const spec = buildLaunchSpec({ accountDir, remoteInfo });
  let child;
  try {
    child = spawnCli(cliPath, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (remoteInfo) remoteInfo.cleanup();
    exitAfterStderr(`[grok-build-acp] failed to launch Grok Build CLI: ${describe(error)}`, 1);
    return;
  }

  let childExited = false;
  let finished = false;
  let aborted = false;
  let exitCode = null;
  let stopCode = null;
  let forceTimer = null;
  let exitDrainTimer = null;
  const cleanupTemp = () => {
    if (remoteInfo) {
      const info = remoteInfo;
      remoteInfo = null;
      info.cleanup();
    }
  };

  const finish = (code) => {
    if (finished) return;
    finished = true;
    clearTimeout(forceTimer);
    clearTimeout(exitDrainTimer);
    cleanupTemp();
    process.exit(code);
  };

  const terminate = () => {
    if (!childExited) killTree(child, 'SIGKILL');
  };

  const stop = (signal) => {
    if (stopCode === null) stopCode = exitCodeFor(null, signal);
    try { child.stdin.end(); } catch {}
    if (!childExited) {
      killTree(child, 'SIGTERM');
      if (!forceTimer) {
        forceTimer = setTimeout(terminate, SIGNAL_GRACE_MS);
        forceTimer.unref();
      }
    }
  };

  const abortWithError = (message, code) => {
    if (aborted) return;
    aborted = true;
    stopCode = code;
    try { process.stderr.write(`[grok-build-acp] ${message}\n`); } catch {}
    stop('SIGTERM');
    setTimeout(() => finish(code), SIGNAL_GRACE_MS + 500).unref();
  };

  child.on('error', (error) => {
    exitAfterStderr(`[grok-build-acp] Grok Build CLI error: ${describe(error)}`, 1);
  });

  child.on('exit', (code, signal) => {
    childExited = true;
    clearTimeout(forceTimer);
    exitCode = exitCodeFor(code, signal);
    if (!finished && !exitDrainTimer) {
      exitDrainTimer = setTimeout(() => {
        finish(stopCode !== null ? stopCode : exitCode);
      }, EXIT_DRAIN_TIMEOUT_MS);
    }
  });

  child.on('close', (code, signal) => {
    childExited = true;
    const finalCode = stopCode !== null
      ? stopCode
      : (exitCode !== null ? exitCode : exitCodeFor(code, signal));
    finish(finalCode);
  });

  const processor = createBridgeProcessor({
    remote,
    onProjectOpened: (cwd) => rememberProject(dirs.cacheDir, cwd),
    onAllowedMcpServersChanged: (servers) => {
      if (remoteInfo) remoteWorkspace.writeAllowedMcpServers(remoteInfo, servers);
    },
  });

  const handleClientLine = (line) => {
    const action = processor.fromClient(line);
    if (action.replyToClient) process.stdout.write(action.replyToClient + '\n');
    if (action.forward) {
      if (!child.stdin.write(action.forward + '\n')) {
        process.stdin.pause();
        child.stdin.once('drain', () => process.stdin.resume());
      }
    }
  };
  const spare = remote ? null : createSpareWarmup({
    cwd: () => readLastProject(dirs.cacheDir) || process.cwd(),
    send: (line) => { if (!childExited && !finished) child.stdin.write(line + '\n'); },
    forward: handleClientLine,
    onStale: () => stop('SIGTERM'),
    readStamp: () => launchStamp(dirs.grokHome),
  });

  createLineReader(process.stdin, (line) => {
    if (finished || aborted || childExited) return;
    if (spare && spare.fromClient(line)) return;
    handleClientLine(line);
  });

  createLineReader(child.stdout, (line) => {
    if (finished || aborted) return;
    if (spare && spare.fromAgent(line)) return;
    const action = processor.fromAgent(line);
    if (action.stderrNote) {
      try { process.stderr.write(action.stderrNote + '\n'); } catch {}
    }
    if (action.abort) {
      abortWithError(action.abort, ISOLATION_EXIT_CODE);
      return;
    }
    if (action.replyToAgent && !childExited) {
      try { child.stdin.write(action.replyToAgent + '\n'); } catch {}
    }
    if (Array.isArray(action.preForward)) {
      for (const pre of action.preForward) process.stdout.write(pre + '\n');
    }
    if (action.forward) process.stdout.write(action.forward + '\n');
  });

  child.stdin.on('error', () => {});
  child.stderr.pipe(process.stderr, { end: false });

  process.stdin.on('end', () => {
    try { child.stdin.end(); } catch {}
    if (childExited || forceTimer) return;
    forceTimer = setTimeout(terminate, STDIN_END_GRACE_MS);
    forceTimer.unref();
  });
  process.stdout.on('error', () => stop('SIGTERM'));

  listenForStop(stop);
  process.on('uncaughtException', (error) => {
    try { process.stderr.write(`[grok-build-acp] internal error: ${describe(error)}\n`); } catch {}
    stop('SIGTERM');
  });
  process.on('exit', () => {
    if (!childExited) killTree(child, 'SIGKILL');
    cleanupTemp();
  });
}

async function main() {
  let activeProbe = null;
  let stopped = false;
  const stopResolve = listenForStop((signal) => {
    stopped = true;
    if (activeProbe) killTree(activeProbe, 'SIGKILL');
    process.exit(exitCodeFor(null, signal));
  });
  let choice;
  try {
    choice = await resolveCliChoice({ onSpawn: (child) => { activeProbe = child; } });
  } finally {
    activeProbe = null;
    stopResolve();
  }
  if (stopped) return;
  if (!choice.path) {
    const detail = choice.detail ? ` (${choice.detail})` : '';
    exitAfterStderr(
      `[grok-build-acp] Grok Build 2.x CLI was not found or could not run${detail}. Install it from Grok plugin settings.`,
      NOT_FOUND_EXIT_CODE,
    );
    return;
  }

  const accountDir = parseAccountDirArg(process.argv);
  const remote = remoteWorkspace.isRemoteWorkspaceLaunch(process.argv);
  if (remoteWorkspace.isGuestWorkspaceLaunch(process.argv)) {
    exitAfterStderr('[grok-build-acp] Sharing Grok with other accounts is not supported.', ISOLATION_EXIT_CODE);
    return;
  }
  await run(choice.path, { accountDir, remote });
}

function start() {
  main().catch((error) => {
    exitAfterStderr(`[grok-build-acp] internal error: ${describe(error)}`, 1);
  });
}

module.exports = {
  buildLaunchSpec,
  classifyRpcError,
  createBridgeProcessor,
  enrichErrorReply,
  liftPromptUsage,
  normalizeConfigOptions,
  start,
};
