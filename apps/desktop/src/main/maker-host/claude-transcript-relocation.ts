import path from 'node:path';

import { relocateClaudeSessionTranscripts } from '@cindy/maker-core';

import { getDbClient } from '../localDb/client/current.js';
import type { DbClient } from '../localDb/client/DbClient.js';
import { createLogger } from '../logger.js';
import { defaultClaudeConfigDirCandidates } from '../maker-orchestration/claudeTranscriptAnchors.js';
import { readClaudeHistoryHome } from './claude-history-home.js';
import { readBoundClaudeConfigDir } from '../subscription-accounts/store.js';

const log = createLogger('claude-transcript-relocation');

export interface LiveCcSessionBridge {
  resolveSdkSessionId(sessionId: string): string | null;
  closeSession(sessionId: string): Promise<void>;
}

let liveCcSessionBridge: LiveCcSessionBridge | null = null;

export function setLiveCcSessionBridge(bridge: LiveCcSessionBridge | null): void {
  liveCcSessionBridge = bridge;
}

function isRealSdkSessionId(id: string | null): id is string {
  return !!id && /^[0-9a-fA-F-]{20,}$/.test(id);
}

async function listMetaSdkSessionIds(sessionId: string, client?: DbClient): Promise<string[]> {
  try {
    const metaRows = await (client ?? getDbClient()).query<{ sid: string | null }>(
      `SELECT DISTINCT json_extract(agent_meta, '$.sdkSessionId') AS sid
       FROM messages
       WHERE session_id = ? AND agent_meta IS NOT NULL AND json_valid(agent_meta)`,
      [sessionId],
    );
    return metaRows
      .map((row) => row.sid)
      .filter((sid): sid is string => typeof sid === 'string' && sid.length > 0);
  } catch (err) {
    log.warn('listMetaSdkSessionIds failed, relocating with DB/live ids only', { sessionId, err });
    return [];
  }
}

export interface ClaudeSdkSessionIdSet {
  ids: string[];
  activeId: string | null;
}

export async function collectClaudeSdkSessionIds(sessionId: string): Promise<ClaudeSdkSessionIdSet> {
  const rawLiveId = liveCcSessionBridge?.resolveSdkSessionId(sessionId) ?? null;
  const liveId = isRealSdkSessionId(rawLiveId) ? rawLiveId : null;
  const rawDbId =
    (
      await getDbClient().queryOne<{ sdkSessionId: string | null }>(
        'SELECT sdk_session_id AS sdkSessionId FROM sessions WHERE id = ? LIMIT 1',
        [sessionId],
      )
    )?.sdkSessionId ?? null;
  const dbId = isRealSdkSessionId(rawDbId) ? rawDbId : null;
  const ids = new Set<string>([liveId, dbId].filter((id): id is string => !!id));
  for (const sid of await listMetaSdkSessionIds(sessionId)) {
    if (isRealSdkSessionId(sid)) ids.add(sid);
  }
  return { ids: [...ids], activeId: liveId ?? dbId };
}

export interface RelocateForSessionMoveResult {
  persistedSdkSessionId: string | null;
}

export async function relocateClaudeTranscriptsForSessionMove(
  sessionId: string,
  oldWorkingDir: string,
  newWorkingDir: string,
  scope?: { client: DbClient; assertCurrent: () => void; preSend?: () => void },
): Promise<RelocateForSessionMoveResult> {
  let persistedSdkSessionId: string | null = null;
  try {
    scope?.assertCurrent();
    const client = scope?.client ?? getDbClient();
    const bridge = liveCcSessionBridge;
    const rawLiveId = bridge?.resolveSdkSessionId(sessionId) ?? null;
    const liveId = isRealSdkSessionId(rawLiveId) ? rawLiveId : null;

    const dbId =
      (
        await client.queryOne<{ sdkSessionId: string | null }>(
          'SELECT sdk_session_id AS sdkSessionId FROM sessions WHERE id = ? LIMIT 1',
          [sessionId],
        )
      )?.sdkSessionId ?? null;

    scope?.assertCurrent();
    if (liveId && liveId !== dbId) {
      await client.exec(
        'UPDATE sessions SET sdk_session_id = ? WHERE id = ?', [liveId, sessionId],
        ...(scope?.preSend ? [scope.preSend] as const : []),
      );
      persistedSdkSessionId = liveId;
    }

    scope?.assertCurrent();
    if (bridge) {
      await bridge.closeSession(sessionId);
    }

    const ids = new Set<string>([liveId, dbId].filter((id): id is string => !!id));
    scope?.assertCurrent();
    for (const sid of await listMetaSdkSessionIds(sessionId, client)) ids.add(sid);
    scope?.assertCurrent();
    const sdkSessionIds = [...ids];
    if (sdkSessionIds.length === 0) {
      log.debug('transcript relocation skipped: no sdk session ids', { sessionId });
      return { persistedSdkSessionId };
    }
    const groups = new Map<string, string[]>();
    for (const id of sdkSessionIds) {
      const home = readClaudeHistoryHome(id) ?? readBoundClaudeConfigDir(id) ?? defaultClaudeConfigDirCandidates()[0];
      const members = groups.get(home) ?? [];
      members.push(id);
      groups.set(home, members);
    }
    const result = { copied: [] as string[], replaced: [] as string[], skipped: [] as string[], missing: [] as string[], targetKeyInexact: false };
    for (const [home, members] of groups) {
      scope?.assertCurrent();
      const moved = await relocateClaudeSessionTranscripts({
        sdkSessionIds: members, oldWorkingDir, newWorkingDir, projectsRoot: path.join(home, 'projects'),
      });
      result.copied.push(...moved.copied);
      result.replaced.push(...moved.replaced);
      result.skipped.push(...moved.skipped);
      result.missing.push(...moved.missing);
      result.targetKeyInexact ||= moved.targetKeyInexact;
    }
    if (result.targetKeyInexact) {
      log.warn('transcript relocation skipped: target project key inexact (path too long)', {
        sessionId,
        oldWorkingDir,
        newWorkingDir,
        liveId,
        copied: result.copied,
        replaced: result.replaced,
        skipped: result.skipped,
        missing: result.missing,
      });
    }
    return { persistedSdkSessionId };
  } catch (err) {
    log.warn('transcript relocation failed (session move proceeds)', {
      sessionId,
      oldWorkingDir,
      newWorkingDir,
      err,
    });
    return { persistedSdkSessionId };
  }
}
