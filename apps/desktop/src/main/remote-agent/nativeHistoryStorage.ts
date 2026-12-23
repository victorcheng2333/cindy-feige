import { readClaudeHistoryHome, claudeHistoryHomeCandidates, rememberClaudeHistoryHome } from '../maker-host/claude-history-home.js';
import { activeOwnerScopeKey } from '../appSessionState.js';
import { readCodexThreadStorageReadOnly } from '../maker-host/codex-thread-storage';
import { dumpCodexThreadStateRows, importSharedCodexThread, removeSharedCodexThread } from '../maker-host/codex-local-sessions';
import { createNativeHistoryStorage, type NativeHistoryStorageDeps } from './nativeHistoryStorageCore';
import type { NativeHistoryStorage } from './nativeHistoryTransfer';

export type { NativeHistoryStorageDeps } from './nativeHistoryStorageCore';

export function nativeHistoryStorage(userDataDir: string, deps?: NativeHistoryStorageDeps): NativeHistoryStorage {
  return createNativeHistoryStorage(userDataDir, {
    readThreadStorage: threadId => readCodexThreadStorageReadOnly(threadId),
    dumpStateRows: (threadId, storage) => dumpCodexThreadStateRows(threadId, storage),
    importThread: params => importSharedCodexThread(params),
    removeThread: (threadId, written) => removeSharedCodexThread(threadId, written),
  }, {
    ...deps,
    readClaudeHistoryHome,
    claudeHistoryHomeCandidates,
    rememberClaudeHistoryHome: nativeId => rememberClaudeHistoryHome(nativeId, { scopeKey: activeOwnerScopeKey(), revision: 'history-import' }),
  });
}
