import { cloudManagementProviderRegistry } from '../host-settings/managementCalls.js';

import type { Maker } from '@cindy/maker-core';
import { BrowserWindow } from 'electron';
import {
  invalidateAntigravityWarmPool,
  readAntigravityOrchestratorExecutorState,
  refreshAntigravityProxyRouting,
} from '../maker-host/antigravity-host.js';
import {
  normalizeAntigravityAutoCompactPct,
  normalizeAntigravityOrchestratorExecutor,
  normalizeAntigravityProxy,
  readAntigravityAutoCompactPctOverride,
  readAntigravityOrchestratorExecutorOverride,
  readAntigravityProxy,
  readAntigravityUseG1Credits,
  writeAntigravityAutoCompactPctOverride,
  writeAntigravityOrchestratorExecutorOverride,
  writeAntigravityProxy,
  writeAntigravityUseG1Credits,
} from '../maker-host/antigravity-proxy-settings-store.js';
import { getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { MAKER_INVOKE } from './channels.js';
import { createLogger } from '../logger.js';

import { readClaudeApiKey } from '../maker-host/auth-adapters.js';
import { clearChatgptBridgeCredentialCache } from '../maker-host/anthropic-responses-bridge-host.js';
import { refreshDiscoveredCodexModels } from '../maker-host/createDesktopProviderService.js';
import { requestCodexModelBackfill } from '../maker-host/index.js';
import { syncOpenAiMediaAfterCodexAuthChange } from '../maker-host/model-discovery/openai-media.js';
import { registerMakerAuthHandlers } from './authHandlers.js';
import { createElectronIpcHandlerRegistry } from './electronIpcRegistry.js';

const log = createLogger('maker-ipc:auth');

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try {
      win.webContents.send(channel, payload);
    } catch (e) {
      log.warn(`broadcast to window failed: ${String(e)}`);
    }
  }
}

export function registerMakerAuthIpc(maker: Maker): void {
  log.info('registering maker:auth:* IPC handlers');
  const registry = createElectronIpcHandlerRegistry();
  function assertProxySettingsAccess(event: unknown) {
    assertTrustedAppRendererEvent(event as Parameters<typeof assertTrustedAppRendererEvent>[0]);
    if (isAppSessionBoundaryPending()) throwIpcError('PRECONDITION_FAILED', 'Wait for the account change to complete.');
  }
  async function recycleAgyRuntimes() {
    invalidateAntigravityWarmPool('settings-changed', { rebuild: true });
    await Promise.all(maker.listActiveSessions()
      .filter(session => session.agentKind === 'antigravity')
      .map(session => session.closeAfterCurrentTurn().catch(() => {
        log.warn('Could not retire the Agy runtime', { sessionId: session.id });
      })));
  }
  registry.handle(MAKER_INVOKE.AGY_PROXY_GET, event => {
    assertProxySettingsAccess(event);
    return readAntigravityProxy() ?? normalizeAntigravityProxy(process.env.CINDY_AGY_PROXY) ?? '';
  });
  registry.handle(MAKER_INVOKE.AGY_PROXY_SET, async (event, value: unknown, ownerId: unknown, generation: unknown) => {
    assertProxySettingsAccess(event);
    const owner = getActiveAppSession();
    if (owner.dataOwnerId !== ownerId || owner.generation !== generation) {
      throwIpcError('PRECONDITION_FAILED', 'The signed-in account changed. Open the proxy setting again.');
    }
    const address = normalizeAntigravityProxy(value);
    if (address === undefined) throwIpcError('INVALID_PARAMS', 'Enter a proxy URL without credentials.');
    const previous = readAntigravityProxy() ?? normalizeAntigravityProxy(process.env.CINDY_AGY_PROXY) ?? '';
    writeAntigravityProxy(address);
    if (previous === address) return address;
    refreshAntigravityProxyRouting();
    await recycleAgyRuntimes();
    return address;
  });
  registry.handle(MAKER_INVOKE.AGY_USE_G1_CREDITS_GET, event => {
    assertProxySettingsAccess(event);
    return readAntigravityUseG1Credits();
  });
  registry.handle(MAKER_INVOKE.AGY_USE_G1_CREDITS_SET, async (event, value: unknown, ownerId: unknown, generation: unknown) => {
    assertProxySettingsAccess(event);
    const owner = getActiveAppSession();
    if (owner.dataOwnerId !== ownerId || owner.generation !== generation) {
      throwIpcError('PRECONDITION_FAILED', 'The signed-in account changed. Reopen settings and try again.');
    }
    if (typeof value !== 'boolean') throwIpcError('INVALID_PARAMS', 'useG1Credits must be a boolean.');
    const previous = readAntigravityUseG1Credits();
    writeAntigravityUseG1Credits(value);
    if (previous === value) return value;
    refreshAntigravityProxyRouting();
    await recycleAgyRuntimes();
    return value;
  });
  registry.handle(MAKER_INVOKE.AGY_EXECUTOR_GET, async event => {
    assertProxySettingsAccess(event);
    return readAntigravityOrchestratorExecutorState();
  });
  registry.handle(MAKER_INVOKE.AGY_EXECUTOR_SET, async (event, value: unknown, ownerId: unknown, generation: unknown) => {
    assertProxySettingsAccess(event);
    const owner = getActiveAppSession();
    if (owner.dataOwnerId !== ownerId || owner.generation !== generation) {
      throwIpcError('PRECONDITION_FAILED', 'The signed-in account changed. Reopen settings and try again.');
    }
    const normalized = normalizeAntigravityOrchestratorExecutor(value);
    if (normalized === undefined) {
      throwIpcError('INVALID_PARAMS', 'Invalid Orchestrator Executor model ID.');
    }
    const previous = readAntigravityOrchestratorExecutorOverride() ?? '';
    writeAntigravityOrchestratorExecutorOverride(normalized);
    if (previous !== normalized) {
      await recycleAgyRuntimes();
    }
    return readAntigravityOrchestratorExecutorState();
  });
  registry.handle(MAKER_INVOKE.AGY_AUTO_COMPACT_GET, event => {
    assertProxySettingsAccess(event);
    return readAntigravityAutoCompactPctOverride();
  });
  registry.handle(MAKER_INVOKE.AGY_AUTO_COMPACT_SET, async (event, value: unknown, ownerId: unknown, generation: unknown) => {
    assertProxySettingsAccess(event);
    const owner = getActiveAppSession();
    if (owner.dataOwnerId !== ownerId || owner.generation !== generation) {
      throwIpcError('PRECONDITION_FAILED', 'The signed-in account changed. Reopen settings and try again.');
    }
    const normalized = normalizeAntigravityAutoCompactPct(value);
    if (normalized === undefined) {
      throwIpcError('INVALID_PARAMS', 'Invalid Agy auto-compact percentage.');
    }
    const previous = readAntigravityAutoCompactPctOverride();
    writeAntigravityAutoCompactPctOverride(normalized);
    if (previous !== normalized) {
      await recycleAgyRuntimes();
    }
    return readAntigravityAutoCompactPctOverride();
  });

  registerMakerAuthHandlers(
    cloudManagementProviderRegistry(registry),
    maker,
    broadcast,
    readClaudeApiKey,
    async (authenticated, liveModelsApplied, isCurrent) => {
      if (!isCurrent()) return;
      clearChatgptBridgeCredentialCache();
      if (!authenticated || !liveModelsApplied) {
        if (authenticated) {
          log.warn('Codex live model refresh was not applied; falling back to models_cache');
        }
        await refreshDiscoveredCodexModels(authenticated, isCurrent);
      }
      if (authenticated && isCurrent()) {
        await requestCodexModelBackfill({ liveModelsApplied });
      }
      syncOpenAiMediaAfterCodexAuthChange();
    },
    undefined,
    { assertAccess: assertProxySettingsAccess, afterLogout: recycleAgyRuntimes },
  );

  log.info('maker:auth:* IPC handlers registered');
}
