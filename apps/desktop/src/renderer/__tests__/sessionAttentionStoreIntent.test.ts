// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';

import type { AgentIslandSessionActivity } from '../../shared/agentIsland';
import { ActiveLocalCompletionAttentionSync } from '@/features/cc-agent/sidebar/ActiveLocalCompletionAttentionSync';
import { __resetAgentIslandActivityForTests } from '@/state/agentIslandActivity';
import { clearSessionScroll, saveSessionScroll } from '@/lib/sessionScrollStore';
import {
  __resetSessionTailReadStoreForTests,
  clearSessionTailReadState,
  setSessionTailReadState,
} from '@/lib/sessionTailReadStore';

import {
  addSessionAttention,
  applyMainSessionAttentionCleared,
  clearSessionAttention,
  clearSessionAttentionMany,
  clearSystemSessionAttention,
  getSessionAttentionKind,
  hasSessionAttention,
  noteRemoteSessionSyncCompleted,
  noteRemoteSessionSyncStarted,
  setRemoteReceiptDisplayReady,
  setRemoteTerminalErrorProbe,
} from '@/lib/sessionAttentionStore';
import { remoteProjectsStore } from '@/features/device-link/remoteProjectsStore';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import {
  applyRemoteSessionActivity,
  getRemoteSessionActivity,
  removeRemoteSessionActivityForDevice,
  removeRemoteSessionActivityEntry,
} from '@/features/device-link/remoteSessionActivityStore';

const ipcClearMock = vi.fn(() => Promise.resolve());
const ipcMarkMock = vi.fn(() => Promise.resolve());
const deviceLinkInvokeMock = vi.fn(() => Promise.resolve());

describe('sessionAttentionStore clear intents', () => {
  beforeEach(() => {
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      notificationClearSessionAttention: ipcClearMock,
      notificationMarkSessionAttention: ipcMarkMock,
      deviceLink: { invoke: deviceLinkInvokeMock },
    };
  });

  afterEach(() => {
    clearSessionAttentionMany(['s1', 's2', 's3', 'rs1'], { intent: 'explicit' });
    remoteProjectsStore.setDeviceSessions('dev1', 'Dev', []);
    vi.clearAllMocks();
  });

  it('passive clear (default) refuses to remove an error badge and sends no IPC', () => {
    addSessionAttention('s1', 'error');
    ipcMarkMock.mockClear();

    expect(clearSessionAttention('s1')).toBe(false);
    expect(hasSessionAttention('s1')).toBe(true);
    expect(getSessionAttentionKind('s1')).toBe('error');
    expect(ipcClearMock).not.toHaveBeenCalled();
  });

  it('passive clear still removes done/awaiting badges and bridges a passive IPC', () => {
    addSessionAttention('s1', 'done');

    expect(clearSessionAttention('s1')).toBe(true);
    expect(hasSessionAttention('s1')).toBe(false);
    expect(ipcClearMock).toHaveBeenCalledWith('s1', 'passive');
  });

  it('explicit clear removes an error badge and bridges an explicit IPC', () => {
    addSessionAttention('s1', 'error');

    expect(clearSessionAttention('s1', { intent: 'explicit' })).toBe(true);
    expect(hasSessionAttention('s1')).toBe(false);
    expect(ipcClearMock).toHaveBeenCalledWith('s1', 'explicit');
  });

  it('explicit clear bridges the IPC even when there is no local badge entry (renderer reload)', () => {
    expect(hasSessionAttention('s1')).toBe(false);

    expect(clearSessionAttention('s1', { intent: 'explicit' })).toBe(false);
    expect(ipcClearMock).toHaveBeenCalledWith('s1', 'explicit');

    ipcClearMock.mockClear();
    expect(clearSessionAttentionMany(['s1', 's2'], { intent: 'explicit' })).toBe(0);
    expect(ipcClearMock).toHaveBeenCalledWith('s1', 'explicit');
    expect(ipcClearMock).toHaveBeenCalledWith('s2', 'explicit');
  });

  it('passive clear with no local entry stays silent (no IPC)', () => {
    expect(clearSessionAttention('s-none')).toBe(false);
    expect(ipcClearMock).not.toHaveBeenCalled();
  });

  it('clearSessionAttentionMany skips error badges when passive and clears them when explicit', () => {
    addSessionAttention('s1', 'done');
    addSessionAttention('s2', 'error');
    addSessionAttention('s3', 'awaiting');

    expect(clearSessionAttentionMany(['s1', 's2', 's3'])).toBe(2);
    expect(hasSessionAttention('s2')).toBe(true);

    expect(clearSessionAttentionMany(['s2'], { intent: 'explicit' })).toBe(1);
    expect(hasSessionAttention('s2')).toBe(false);
  });
});

describe('main 广播的会话已读消费(applyMainSessionAttentionCleared)', () => {
  beforeEach(() => {
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      notificationClearSessionAttention: ipcClearMock,
      notificationMarkSessionAttention: ipcMarkMock,
      deviceLink: { invoke: deviceLinkInvokeMock },
    };
  });

  afterEach(() => {
    clearSessionAttentionMany(['s1'], { intent: 'explicit' });
    vi.clearAllMocks();
  });

  it('removes the local badge without bridging IPC back (no echo loop)', () => {
    addSessionAttention('s1', 'done');
    ipcClearMock.mockClear();
    deviceLinkInvokeMock.mockClear();

    applyMainSessionAttentionCleared('s1', 'passive');

    expect(hasSessionAttention('s1')).toBe(false);
    expect(ipcClearMock).not.toHaveBeenCalled();
    expect(deviceLinkInvokeMock).not.toHaveBeenCalled();
  });

  it('passive push keeps error badges (double-layer immunity with main)', () => {
    addSessionAttention('s1', 'error');

    applyMainSessionAttentionCleared('s1', 'passive');
    expect(hasSessionAttention('s1')).toBe(true);

    applyMainSessionAttentionCleared('s1', 'explicit');
    expect(hasSessionAttention('s1')).toBe(false);
  });
});

describe('clearSystemSessionAttention 的远程路由', () => {
  beforeEach(() => {
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      notificationClearSessionAttention: ipcClearMock,
      notificationMarkSessionAttention: ipcMarkMock,
      deviceLink: { invoke: deviceLinkInvokeMock },
    };
  });

  afterEach(() => {
    setRemoteReceiptDisplayReady('rs1', true);
    noteRemoteSessionSyncCompleted('rs1', noteRemoteSessionSyncStarted('rs1'));
    setRemoteReceiptDisplayReady('rs1', false);
    remoteProjectsStore.setDeviceSessions('dev1', 'Dev', []);
    vi.clearAllMocks();
  });

  const seedRemote = () => {
    remoteProjectsStore.setDeviceSessions('dev1', 'Dev', [
      { id: 'rs1' } as never,
    ]);
  };

  it('local sessions only bridge the local IPC', () => {
    clearSystemSessionAttention('local-s', 'passive');

    expect(ipcClearMock).toHaveBeenCalledWith('local-s', 'passive');
    expect(deviceLinkInvokeMock).not.toHaveBeenCalled();
  });

  it('holds a passive receipt until a sync that started after the enqueue completes', () => {
    seedRemote();
    setRemoteReceiptDisplayReady('rs1', true);

    clearSystemSessionAttention('rs1', 'passive');
    expect(ipcClearMock).toHaveBeenCalledWith('rs1', 'passive');
    expect(deviceLinkInvokeMock).not.toHaveBeenCalled();

    const token = noteRemoteSessionSyncStarted('rs1');
    noteRemoteSessionSyncCompleted('rs1', token);
    expect(deviceLinkInvokeMock).toHaveBeenCalledWith(
      'dev1',
      'notification:clear-session-attention',
      ['rs1', 'passive'],
    );
  });

  it('consumes shared completion locally after display and fresh sync, without clearing the host', () => {
    const peer = sharedTaskHostPeer('shared-task', 'host-device');
    const id = 'shared-session';
    remoteProjectsStore.setDeviceSessions(peer, 'Host', [{ id } as never]);
    const completed = { sessionId: id, phase: 'completed', attention: true, compactDetail: 'Done', completionToken: 'turn-1' };
    try {
      applyRemoteSessionActivity(peer, completed);
      clearSystemSessionAttention(id);
      expect(getRemoteSessionActivity(id, peer)?.attention).toBe(true);
      setRemoteReceiptDisplayReady(id, true);
      noteRemoteSessionSyncCompleted(id, noteRemoteSessionSyncStarted(id));
      expect(getRemoteSessionActivity(id, peer)?.attention ?? false).toBe(false);
      expect(deviceLinkInvokeMock).not.toHaveBeenCalled();
      applyRemoteSessionActivity(peer, completed);
      expect(getRemoteSessionActivity(id, peer)?.attention ?? false).toBe(false);
      applyRemoteSessionActivity(peer, { ...completed, completionNotification: 'silent', compactDetail: 'Final summary' });
      expect(getRemoteSessionActivity(id, peer)?.attention ?? false).toBe(false);
      applyRemoteSessionActivity(peer, { ...completed, completionToken: 'turn-2' });
      expect(getRemoteSessionActivity(id, peer)?.attention).toBe(true);
      clearSystemSessionAttention(id);
      noteRemoteSessionSyncCompleted(id, noteRemoteSessionSyncStarted(id));
      applyRemoteSessionActivity(peer, { ...completed, completionToken: undefined, phase: 'running' });
      clearSystemSessionAttention(id);
      noteRemoteSessionSyncCompleted(id, noteRemoteSessionSyncStarted(id));
      expect(getRemoteSessionActivity(id, peer)?.phase).toBe('running');
      applyRemoteSessionActivity(peer, { ...completed, completionToken: undefined });
      expect(getRemoteSessionActivity(id, peer)?.attention).toBe(true);
      for (const phase of ['needs-interaction', 'error']) {
        applyRemoteSessionActivity(peer, { ...completed, phase });
        clearSystemSessionAttention(id);
        noteRemoteSessionSyncCompleted(id, noteRemoteSessionSyncStarted(id));
        expect(getRemoteSessionActivity(id, peer)).toMatchObject({ phase, attention: true });
      }
      expect(deviceLinkInvokeMock).not.toHaveBeenCalled();
    } finally {
      clearSystemSessionAttention(id, 'explicit');
      setRemoteReceiptDisplayReady(id, false);
      remoteProjectsStore.setDeviceSessions(peer, 'Host', []);
      removeRemoteSessionActivityForDevice(peer);
    }
  });

  it('explicit receipts release on display-ready without waiting for a fresh sync', () => {
    seedRemote();
    setRemoteReceiptDisplayReady('rs1', true);

    clearSystemSessionAttention('rs1', 'explicit');

    expect(deviceLinkInvokeMock).toHaveBeenCalledWith(
      'dev1',
      'notification:clear-session-attention',
      ['rs1', 'explicit'],
    );
  });

  it('preserves explicit receipts across a temporarily missing origin window', () => {
    seedRemote();
    setRemoteReceiptDisplayReady('rs1', true);
    remoteProjectsStore.setDeviceSessions('dev1', 'Dev', []);

    clearSystemSessionAttention('rs1', 'explicit');
    expect(deviceLinkInvokeMock).not.toHaveBeenCalled();

    seedRemote();
    clearSystemSessionAttention('rs1', 'passive');
    expect(deviceLinkInvokeMock).toHaveBeenCalledTimes(1);
    expect(deviceLinkInvokeMock).toHaveBeenCalledWith(
      'dev1',
      'notification:clear-session-attention',
      ['rs1', 'explicit'],
    );
  });

  it('restores explicit receipts to the queue when the tunnel fails transiently', async () => {
    vi.useFakeTimers();
    try {
      seedRemote();
      setRemoteReceiptDisplayReady('rs1', true);
      deviceLinkInvokeMock.mockRejectedValue(new Error('[DEVICE_OFFLINE] target offline'));

      clearSystemSessionAttention('rs1', 'explicit');
      await vi.advanceTimersByTimeAsync(30_000);
      expect(deviceLinkInvokeMock.mock.calls.length).toBeGreaterThanOrEqual(2);

      deviceLinkInvokeMock.mockClear();
      deviceLinkInvokeMock.mockResolvedValue(undefined as never);
      noteRemoteSessionSyncCompleted('rs1', noteRemoteSessionSyncStarted('rs1'));
      expect(deviceLinkInvokeMock).toHaveBeenCalledWith(
        'dev1',
        'notification:clear-session-attention',
        ['rs1', 'explicit'],
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('explicit receipts never wait on sync freshness (no display-sourced tier)', () => {
    seedRemote();
    setRemoteReceiptDisplayReady('rs1', true);
    noteRemoteSessionSyncStarted('rs1');

    clearSystemSessionAttention('rs1', 'explicit');
    expect(deviceLinkInvokeMock).toHaveBeenCalledWith(
      'dev1',
      'notification:clear-session-attention',
      ['rs1', 'explicit'],
    );
  });

  it('downgrades stale explicit receipts when new unread arrives while pending', () => {
    seedRemote();
    setRemoteReceiptDisplayReady('rs1', true);
    remoteProjectsStore.setDeviceSessions('dev1', 'Dev', []);

    clearSystemSessionAttention('rs1', 'explicit');
    expect(deviceLinkInvokeMock).not.toHaveBeenCalled();

    applyRemoteSessionActivity('dev1', {
      sessionId: 'rs1',
      phase: 'completed',
      attention: true,
      compactDetail: '',
    });

    seedRemote();
    noteRemoteSessionSyncCompleted('rs1', noteRemoteSessionSyncStarted('rs1'));
    expect(deviceLinkInvokeMock).toHaveBeenCalledTimes(1);
    expect(deviceLinkInvokeMock).toHaveBeenCalledWith(
      'dev1',
      'notification:clear-session-attention',
      ['rs1', 'passive'],
    );
    removeRemoteSessionActivityEntry('rs1', 'dev1');
  });

  it('aborts in-flight retries when new unread arrives, then re-queues as passive', async () => {
    vi.useFakeTimers();
    try {
      seedRemote();
      setRemoteReceiptDisplayReady('rs1', true);
      deviceLinkInvokeMock.mockRejectedValue(new Error('[DEVICE_OFFLINE] target offline'));

      clearSystemSessionAttention('rs1', 'explicit');
      expect(deviceLinkInvokeMock).toHaveBeenCalledTimes(1);

      applyRemoteSessionActivity('dev1', {
        sessionId: 'rs1',
        phase: 'completed',
        attention: true,
        compactDetail: '',
      });
      deviceLinkInvokeMock.mockClear();
      deviceLinkInvokeMock.mockResolvedValue(undefined as never);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(deviceLinkInvokeMock).not.toHaveBeenCalled();

      noteRemoteSessionSyncCompleted('rs1', noteRemoteSessionSyncStarted('rs1'));
      expect(deviceLinkInvokeMock).toHaveBeenCalledWith(
        'dev1',
        'notification:clear-session-attention',
        ['rs1', 'passive'],
      );
      removeRemoteSessionActivityEntry('rs1', 'dev1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('falls back to the terminal-error probe when the activity mirror is missing', () => {
    seedRemote();
    setRemoteReceiptDisplayReady('rs1', true);
    setRemoteTerminalErrorProbe(() => true);
    try {
      clearSystemSessionAttention('rs1', 'passive');
      noteRemoteSessionSyncCompleted('rs1', noteRemoteSessionSyncStarted('rs1'));
      expect(deviceLinkInvokeMock).not.toHaveBeenCalled();

      clearSystemSessionAttention('rs1', 'explicit');
      expect(deviceLinkInvokeMock).toHaveBeenCalledWith(
        'dev1',
        'notification:clear-session-attention',
        ['rs1', 'explicit'],
      );
    } finally {
      setRemoteTerminalErrorProbe(null);
    }
  });

  it('withholds passive receipts while the host session shows unread error', () => {
    seedRemote();
    setRemoteReceiptDisplayReady('rs1', true);
    applyRemoteSessionActivity('dev1', {
      sessionId: 'rs1',
      phase: 'error',
      attention: true,
      compactDetail: '',
    });

    clearSystemSessionAttention('rs1', 'passive');
    noteRemoteSessionSyncCompleted('rs1', noteRemoteSessionSyncStarted('rs1'));
    expect(deviceLinkInvokeMock).not.toHaveBeenCalled();

    clearSystemSessionAttention('rs1', 'explicit');
    expect(deviceLinkInvokeMock).toHaveBeenCalledWith(
      'dev1',
      'notification:clear-session-attention',
      ['rs1', 'explicit'],
    );

    removeRemoteSessionActivityEntry('rs1', 'dev1');
  });

  it('a sync already in flight at enqueue time does not release the receipt', () => {
    seedRemote();
    setRemoteReceiptDisplayReady('rs1', true);

    const inflight = noteRemoteSessionSyncStarted('rs1');
    clearSystemSessionAttention('rs1', 'passive');
    noteRemoteSessionSyncCompleted('rs1', inflight);
    expect(deviceLinkInvokeMock).not.toHaveBeenCalled();

    const fresh = noteRemoteSessionSyncStarted('rs1');
    noteRemoteSessionSyncCompleted('rs1', fresh);
    expect(deviceLinkInvokeMock).toHaveBeenCalledTimes(1);
    expect(deviceLinkInvokeMock).toHaveBeenCalledWith(
      'dev1',
      'notification:clear-session-attention',
      ['rs1', 'passive'],
    );
  });

  it('explicit receipts bypass display-ready (mark-read targets unopened sessions); passive stays gated', () => {
    seedRemote();

    clearSystemSessionAttention('rs1', 'explicit');
    expect(deviceLinkInvokeMock).toHaveBeenCalledTimes(1);
    expect(deviceLinkInvokeMock).toHaveBeenCalledWith(
      'dev1',
      'notification:clear-session-attention',
      ['rs1', 'explicit'],
    );

    deviceLinkInvokeMock.mockClear();
    clearSystemSessionAttention('rs1', 'passive');
    noteRemoteSessionSyncCompleted('rs1', noteRemoteSessionSyncStarted('rs1'));
    expect(deviceLinkInvokeMock).not.toHaveBeenCalled();

    setRemoteReceiptDisplayReady('rs1', true);
    expect(deviceLinkInvokeMock).toHaveBeenCalledTimes(1);
    expect(deviceLinkInvokeMock).toHaveBeenCalledWith(
      'dev1',
      'notification:clear-session-attention',
      ['rs1', 'passive'],
    );
    setRemoteReceiptDisplayReady('rs1', false);
  });

  it('clears a remote session local green dot when the host broadcasts a read-clear, without echoing back', () => {
    seedRemote();
    ipcMarkMock.mockClear();
    ipcClearMock.mockClear();
    deviceLinkInvokeMock.mockClear();

    addSessionAttention('rs1', 'done');
    expect(hasSessionAttention('rs1')).toBe(true);
    expect(ipcMarkMock).not.toHaveBeenCalled();

    applyRemoteSessionActivity('other-dev', { sessionId: 'rs1', phase: 'completed', attention: false });
    expect(hasSessionAttention('rs1')).toBe(true);

    applyRemoteSessionActivity('dev1', { sessionId: 'rs1', phase: 'completed', attention: false });
    expect(hasSessionAttention('rs1')).toBe(false);
    expect(ipcClearMock).toHaveBeenCalledWith('rs1', 'passive');
    expect(deviceLinkInvokeMock).not.toHaveBeenCalled();
  });
});

describe('ActiveLocalCompletionAttentionSync', () => {
  let activityListener: ((list: AgentIslandSessionActivity[]) => void) | undefined;

  const makeIslandCompletedActivity = (sessionId: string): AgentIslandSessionActivity => ({
    sessionId,
    phase: 'completed',
    compactDetail: 'Done',
    currentActionSummary: '运行已正常结束',
    attention: true,
    startedAtMs: 1_000,
    lastActivityAtMs: 2_000,
    workflow: null,
    turnGeneration: null,
    gracefulStopState: 'none',
    source: 'live',
  });

  beforeEach(() => {
    activityListener = undefined;
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      notificationClearSessionAttention: ipcClearMock,
      notificationMarkSessionAttention: ipcMarkMock,
      deviceLink: { invoke: deviceLinkInvokeMock },
      agentIsland: {
        onSessionActivity: (cb: (list: AgentIslandSessionActivity[]) => void) => {
          activityListener = cb;
          return () => {};
        },
      },
    };
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  afterEach(() => {
    cleanup();
    __resetAgentIslandActivityForTests();
    __resetSessionTailReadStoreForTests();
    clearSessionScroll('local-a');
    clearSessionScroll('local-b');
    clearSessionScroll('local-c');
    clearSessionAttentionMany(['local-a', 'local-b', 'local-c', 'rs-sync'], {
      intent: 'explicit',
    });
    remoteProjectsStore.setDeviceSessions('dev1', 'Dev', []);
    setRemoteReceiptDisplayReady('rs-sync', false);
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('clears local done attention and island completed unread immediately when focused, leaving other sessions intact', () => {
    addSessionAttention('local-a', 'done');
    addSessionAttention('local-b', 'done');
    ipcClearMock.mockClear();

    render(createElement(ActiveLocalCompletionAttentionSync, { sessionId: 'local-a' }));

    expect(hasSessionAttention('local-a')).toBe(false);
    expect(hasSessionAttention('local-b')).toBe(true);
    expect(ipcClearMock).toHaveBeenCalledWith('local-a', 'passive');

    ipcClearMock.mockClear();
    act(() => {
      activityListener?.([makeIslandCompletedActivity('local-a')]);
    });
    expect(ipcClearMock).toHaveBeenCalledWith('local-a', 'passive');
  });

  it('keeps local done attention while blurred and clears it when window focus returns', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    addSessionAttention('local-a', 'done');
    ipcClearMock.mockClear();

    render(createElement(ActiveLocalCompletionAttentionSync, { sessionId: 'local-a' }));
    expect(hasSessionAttention('local-a')).toBe(true);
    expect(ipcClearMock).not.toHaveBeenCalled();

    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(hasSessionAttention('local-a')).toBe(false);
    expect(ipcClearMock).toHaveBeenCalledWith('local-a', 'passive');
  });

  it('never clears error or awaiting attention on the active focused session', () => {
    addSessionAttention('local-a', 'error');
    addSessionAttention('local-b', 'awaiting');
    ipcClearMock.mockClear();

    const view = render(createElement(ActiveLocalCompletionAttentionSync, { sessionId: 'local-a' }));
    expect(getSessionAttentionKind('local-a')).toBe('error');
    expect(ipcClearMock).not.toHaveBeenCalled();

    view.rerender(createElement(ActiveLocalCompletionAttentionSync, { sessionId: 'local-b' }));
    expect(getSessionAttentionKind('local-b')).toBe('awaiting');
    expect(ipcClearMock).not.toHaveBeenCalled();
  });

  it('does not bypass remote receipt freshness for remote sessions', () => {
    remoteProjectsStore.setDeviceSessions('dev1', 'Dev', [
      { id: 'rs-sync', deviceLinkDeviceId: 'dev1' } as never,
    ]);
    addSessionAttention('rs-sync', 'done');
    deviceLinkInvokeMock.mockClear();

    render(createElement(ActiveLocalCompletionAttentionSync, { sessionId: 'rs-sync' }));
    expect(hasSessionAttention('rs-sync')).toBe(true);
    expect(deviceLinkInvokeMock).not.toHaveBeenCalled();
  });

  it('keeps local done attention, island unread, and schedule runs unread while scrolled up, clearing them once scrolled to bottom while focused', () => {
    addSessionAttention('local-a', 'done');
    setSessionTailReadState('local-a', 'view-1', false);
    const markRunsRead = vi.fn();
    ipcClearMock.mockClear();

    render(
      createElement(ActiveLocalCompletionAttentionSync, {
        sessionId: 'local-a',
        hasUnreadScheduleRun: true,
        onMarkAutomationRunsRead: markRunsRead,
      }),
    );

    expect(hasSessionAttention('local-a')).toBe(true);
    expect(ipcClearMock).not.toHaveBeenCalled();
    expect(markRunsRead).not.toHaveBeenCalled();

    act(() => {
      activityListener?.([makeIslandCompletedActivity('local-a')]);
    });
    expect(ipcClearMock).not.toHaveBeenCalled();

    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    act(() => {
      setSessionTailReadState('local-a', 'view-1', true);
    });
    expect(hasSessionAttention('local-a')).toBe(true);
    expect(ipcClearMock).not.toHaveBeenCalled();
    expect(markRunsRead).not.toHaveBeenCalled();

    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(hasSessionAttention('local-a')).toBe(false);
    expect(ipcClearMock).toHaveBeenCalledWith('local-a', 'passive');
    expect(markRunsRead).toHaveBeenCalledWith('local-a');
  });

  it('keeps unread dots when switching away from a scrolled-up session and clears only after returning and jumping to bottom', () => {
    addSessionAttention('local-a', 'done');
    addSessionAttention('local-c', 'done');
    setSessionTailReadState('local-a', 'view-a', false);
    ipcClearMock.mockClear();

    const view = render(createElement(ActiveLocalCompletionAttentionSync, { sessionId: 'local-a' }));
    expect(hasSessionAttention('local-a')).toBe(true);
    expect(hasSessionAttention('local-c')).toBe(true);
    expect(ipcClearMock).not.toHaveBeenCalled();

    act(() => {
      saveSessionScroll('local-a', {
        windowAnchorKey: null,
        viewportTopKey: 'm1',
        offset: 0,
        isNearBottom: false,
      });
      clearSessionTailReadState('local-a', 'view-a');
      view.rerender(createElement(ActiveLocalCompletionAttentionSync, { sessionId: 'local-b' }));
    });
    expect(hasSessionAttention('local-a')).toBe(true);
    expect(hasSessionAttention('local-c')).toBe(true);
    expect(ipcClearMock).not.toHaveBeenCalled();

    act(() => {
      setSessionTailReadState('local-a', 'view-a2', false);
      view.rerender(createElement(ActiveLocalCompletionAttentionSync, { sessionId: 'local-a' }));
    });
    expect(hasSessionAttention('local-a')).toBe(true);
    expect(hasSessionAttention('local-c')).toBe(true);
    expect(ipcClearMock).not.toHaveBeenCalled();

    act(() => {
      setSessionTailReadState('local-a', 'view-a2', true);
    });
    expect(hasSessionAttention('local-a')).toBe(false);
    expect(hasSessionAttention('local-c')).toBe(true);
    expect(ipcClearMock).toHaveBeenCalledWith('local-a', 'passive');
  });
});

describe('sessionAttentionStore restart persistence (done only)', () => {
  beforeEach(() => {
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      notificationClearSessionAttention: ipcClearMock,
      notificationMarkSessionAttention: ipcMarkMock,
      deviceLink: { invoke: deviceLinkInvokeMock },
    };
    window.localStorage.clear();
  });
  afterEach(() => {
    clearSessionAttentionMany(['p-done', 'p-wait', 'p-err', 'p-seen'], { intent: 'explicit' });
    setDataOwnerGeneration(null);
    window.localStorage.clear();
    vi.clearAllMocks();
  });

  it('restores unread completions for the same account without replaying reminders', async () => {
    setDataOwnerGeneration('att-alice', 1);
    addSessionAttention('p-done', 'done');
    addSessionAttention('p-wait', 'awaiting');
    addSessionAttention('p-err', 'done');
    addSessionAttention('p-err', 'error');
    addSessionAttention('p-seen', 'done');
    clearSessionAttention('p-seen');

    // reset-modules: sessionAttentionStore 的内存角标表与已读回账号集合（模拟应用重启）
    vi.resetModules();
    const fresh = await import('@/lib/sessionAttentionStore');
    ipcMarkMock.mockClear();
    fresh.hydrateSessionAttentionForOwner('att-bob');
    expect(fresh.getSessionAttentionKind('p-done')).toBeUndefined();
    fresh.hydrateSessionAttentionForOwner('att-alice');
    expect(fresh.getSessionAttentionKind('p-done')).toBe('done');
    expect(fresh.getSessionAttentionKind('p-wait')).toBeUndefined();
    expect(fresh.getSessionAttentionKind('p-err')).toBeUndefined();
    expect(fresh.getSessionAttentionKind('p-seen')).toBeUndefined();
    expect(ipcMarkMock).not.toHaveBeenCalled();
  });

  it('explicit mark-as-read drops a persisted dot this window never loaded', async () => {
    setDataOwnerGeneration('att-alice', 1);
    addSessionAttention('p-done', 'done');

    // reset-modules: 模拟另一个窗口(内存里没有 p-done,也未读回)
    vi.resetModules();
    const other = await import('@/lib/sessionAttentionStore');
    (await import('@/contexts/dataOwnerGeneration')).setDataOwnerGeneration('att-alice', 1);
    other.clearSessionAttention('p-done', { intent: 'explicit' });

    // reset-modules: 模拟应用重启后读回
    vi.resetModules();
    const fresh = await import('@/lib/sessionAttentionStore');
    fresh.hydrateSessionAttentionForOwner('att-alice');
    expect(fresh.getSessionAttentionKind('p-done')).toBeUndefined();
  });

  it('a read broadcast from main drops a persisted dot this window never loaded', async () => {
    setDataOwnerGeneration('att-alice', 1);
    addSessionAttention('p-done', 'done');

    // reset-modules: 模拟另一个窗口(内存里没有 p-done,也未读回)
    vi.resetModules();
    const other = await import('@/lib/sessionAttentionStore');
    (await import('@/contexts/dataOwnerGeneration')).setDataOwnerGeneration('att-alice', 1);
    other.applyMainSessionAttentionCleared('p-done', 'passive');

    // reset-modules: 模拟应用重启后读回
    vi.resetModules();
    const fresh = await import('@/lib/sessionAttentionStore');
    fresh.hydrateSessionAttentionForOwner('att-alice');
    expect(fresh.getSessionAttentionKind('p-done')).toBeUndefined();
  });
});
