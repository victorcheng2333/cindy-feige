import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  isSharedTaskPeer,
  REMOTE_DESKTOP_CHANNEL,
  type RemoteDesktopCapabilities,
} from '@cindy/device-link';
import { isMobilePlatform } from '@cindy/maker-shared/device-list';
import { extractIpcError } from '@/utils/ipcError';
import { isWindowHidden } from '@/lib/hiddenAnimationGate';
import { useRemoteDevices } from '@/features/device-link/remoteProjectsStore';
import {
  useDeviceLinkDeviceList,
  useDeviceLinkDeviceListRequestState,
} from '@/features/device-link/useDeviceLinkDeviceList';
import { revokedDevicesStore } from '@/features/device-link/revokedDevicesStore';
import { unresponsiveDevicesStore } from '@/features/device-link/unresponsiveDevicesStore';
import { isTransientRemoteError } from '@/features/device-link/refreshRemoteSessions';

const CHECK_FAILED = 'remoteDesktop.shortcut.checkFailed';
const CHECK_INTERRUPTED = 'remoteDesktop.shortcut.checkInterrupted';
const OFFLINE = 'remoteDesktop.shortcut.offline';
// Probe outcomes that may change without a presence edge: repeat them automatically
// with bounded backoff and when the shortcut is revealed instead of keeping a stale failure.
const RETRYABLE_PROBE_REASONS = new Set([CHECK_FAILED, CHECK_INTERRUPTED, OFFLINE]);
const AUTO_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;

function extractErrorCode(error: unknown): string {
  const parsed = extractIpcError(error);
  return parsed
    ? parsed.code + ' ' + parsed.message
    : error instanceof Error
      ? error.message
      : '';
}

function isNonAutoRetryableError(error: unknown): boolean {
  return extractErrorCode(error).includes('DESKTOP_AUTHENTICATION_REQUIRED');
}

export function remoteDesktopUnavailableReason(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return CHECK_FAILED;
  const caps = value as Partial<RemoteDesktopCapabilities>;
  if (caps.version !== 1) return 'remoteDesktop.upgrade';
  if (typeof caps.enabled !== 'boolean') return CHECK_FAILED;
  if (!caps.enabled) return 'remoteDesktop.disabled';
  if (caps.permissions?.screenRecording === 'missing')
    return 'remoteDesktop.shortcut.screenRecordingRequired';
  if (
    !Array.isArray(caps.displays) ||
    !caps.displays.some(
      (display) =>
        display &&
        typeof display.id === 'string' &&
        display.id.length > 0 &&
        Number.isFinite(display.width) &&
        display.width > 0 &&
        Number.isFinite(display.height) &&
        display.height > 0,
    )
  )
    return 'remoteDesktop.shortcut.noDisplay';
  return null;
}

export function remoteDesktopAvailabilityError(error: unknown): string {
  const code = extractErrorCode(error);
  if (code.includes('ACCESS_REVOKED')) return 'remoteDesktop.accessRevoked';
  if (code.includes('CONTROL_DISABLED')) return 'remoteDesktop.shortcut.controlDisabled';
  if (code.includes('REMOTE_DISABLED')) return 'remoteDesktop.remoteDisabled';
  if (code.includes('CHANNEL_NOT_ALLOWED')) return 'remoteDesktop.upgrade';
  if (code.includes('NOT_SUPPORTED')) return 'remoteDesktop.shortcut.unsupported';
  if (code.includes('DESKTOP_DISABLED') || code.includes('DESKTOP_UNAVAILABLE'))
    return 'remoteDesktop.disabled';
  if (code.includes('PEER_OFFLINE') || code.includes('DEVICE_OFFLINE')) return OFFLINE;
  // A link that is reconnecting, congested or behind an open circuit says
  // nothing about the remote desktop itself; the user can check again.
  if (
    isTransientRemoteError(code) ||
    code.includes('INVOKE_TIMEOUT') ||
    code.includes('DEVICE_UNRESPONSIVE') ||
    code.includes('DEVICE_LINK_BUSY')
  )
    return CHECK_INTERRUPTED;
  return CHECK_FAILED;
}

export function useRemoteDesktopAvailability(deviceId: string) {
  const devices = useDeviceLinkDeviceList();
  const { status: directoryStatus } = useDeviceLinkDeviceListRequestState();
  const syncedDevices = useRemoteDevices();
  const revoked = useSyncExternalStore(
    revokedDevicesStore.subscribe,
    revokedDevicesStore.getSnapshot,
  );
  const unresponsive = useSyncExternalStore(
    unresponsiveDevicesStore.subscribe,
    unresponsiveDevicesStore.getSnapshot,
  );
  const sharedTask = isSharedTaskPeer(deviceId);
  const device = devices?.find((entry) => entry.deviceId === deviceId);
  const liveConnected =
    !sharedTask && syncedDevices.some((entry) => entry.deviceId === deviceId && entry.connected);
  const directoryOffline = !!device && !device.online;
  const online = (device?.online ?? false) || liveConnected;
  const denied = revoked.has(deviceId);
  const blockedReason = denied
    ? 'remoteDesktop.accessRevoked'
    : sharedTask || (device && (device.isSelf || isMobilePlatform(device.platform)))
      ? 'remoteDesktop.shortcut.unsupported'
      : !device && !liveConnected
        ? directoryStatus === 'loading'
          ? null
          : CHECK_FAILED
        : !online
          ? OFFLINE
          : device && !device.controlEnabled
            ? 'remoteDesktop.shortcut.controlDisabled'
            : device && !directoryOffline && !device.remoteControlEnabled
              ? 'remoteDesktop.remoteDisabled'
              : device && device.remoteDesktopEnabled === false
                ? 'remoteDesktop.disabled'
                : unresponsive.has(deviceId)
                  ? 'remoteDesktop.shortcut.unresponsive'
                  : null;
  // Presence/permission/responsiveness/link-reset changes invalidate a check;
  // hover, directory object refreshes, and routine 30-minute directory budget
  // renewals (list -> null/loading -> same list) do not, except that `retry`
  // repeats a probe the link interrupted. Keep this scoped to the mounted row.
  const present = !!device || liveConnected;
  const version = device?.appVersion ?? '';
  const platform = device?.platform ?? '';
  const remoteDesktopFlag =
    device?.remoteDesktopEnabled === undefined ? '' : String(device.remoteDesktopEnabled);
  const [attemptState, setAttemptState] = useState({ count: 0, background: false });
  const [resetEpoch, setResetEpoch] = useState(0);
  const baseScopeKey =
    present && !blockedReason
      ? `${deviceId}\0${version}\0${platform}\0${remoteDesktopFlag}\0${resetEpoch}`
      : null;
  const probeKey = baseScopeKey ? `${baseScopeKey}\0${attemptState.count}` : null;
  const [checked, setChecked] = useState<{
    deviceId: string;
    key: string;
    baseScopeKey: string;
    resetEpoch: number;
    reason: string | null;
    autoRetryable: boolean;
  } | null>(null);
  const checkedRef = useRef(checked);
  const autoRetryRef = useRef({ key: '', count: 0 });
  const pendingReconnectRef = useRef(false);
  if (autoRetryRef.current.key !== (baseScopeKey ?? '')) {
    autoRetryRef.current = { key: baseScopeKey ?? '', count: 0 };
    pendingReconnectRef.current = false;
  }
  const retry = useCallback(() => {
    pendingReconnectRef.current = false;
    setAttemptState((value) => ({ count: value.count + 1, background: false }));
  }, []);

  // Invalidate any cached probe on real disconnect, directory invalidation, or
  // negative presence edge (even if a quick status/presence flip collapses
  // before React renders an intermediate blocked frame).
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.electronAPI?.deviceLink : undefined;
    const invalidate = () => {
      if (checkedRef.current === null) return;
      checkedRef.current = null;
      setChecked(null);
      setResetEpoch((value) => value + 1);
    };
    const offStatus = api?.onStatusChanged?.(({ status }) => {
      if (status !== 'online') invalidate();
    });
    const offInvalidated = api?.onDeviceDirectoryInvalidated?.(() => {
      invalidate();
    });
    const offPresence = api?.onPresenceChanged?.((snapshot) => {
      if (snapshot.deviceId !== deviceId) return;
      if (
        !snapshot.online ||
        !snapshot.remoteControlEnabled ||
        snapshot.remoteDesktopEnabled === false ||
        (snapshot.remoteDesktopEnabled === true &&
          checkedRef.current !== null &&
          checkedRef.current.reason !== null)
      ) {
        invalidate();
      }
    });
    return () => {
      offStatus?.();
      offInvalidated?.();
      offPresence?.();
    };
  }, [deviceId]);

  // Probe when an eligible device first appears (or its eligibility epoch
  // genuinely changes), independently of pointer/focus.
  useEffect(() => {
    if (blockedReason) {
      checkedRef.current = null;
      setChecked((prev) => (prev === null ? prev : null));
      return;
    }
    if (!probeKey) return;
    if (checkedRef.current?.key === probeKey) return;
    let current = true;
    void Promise.resolve()
      .then(() =>
        current
          ? window.electronAPI.deviceLink.invoke(deviceId, REMOTE_DESKTOP_CHANNEL, [
              { op: 'capabilities' },
            ])
          : undefined,
      )
      .then((value) => {
        if (!current) return;
        const nextReason = remoteDesktopUnavailableReason(value);
        if (nextReason === null) {
          autoRetryRef.current = { key: baseScopeKey!, count: 0 };
          pendingReconnectRef.current = false;
        }
        const next = {
          deviceId,
          key: probeKey,
          baseScopeKey: baseScopeKey!,
          resetEpoch,
          reason: nextReason,
          autoRetryable: RETRYABLE_PROBE_REASONS.has(nextReason ?? ''),
        };
        checkedRef.current = next;
        setChecked(next);
      })
      .catch((error: unknown) => {
        if (!current) return;
        const nextReason = remoteDesktopAvailabilityError(error);
        const next = {
          deviceId,
          key: probeKey,
          baseScopeKey: baseScopeKey!,
          resetEpoch,
          reason: nextReason,
          autoRetryable: RETRYABLE_PROBE_REASONS.has(nextReason) && !isNonAutoRetryableError(error),
        };
        checkedRef.current = next;
        setChecked(next);
      });
    return () => {
      current = false;
    };
  }, [blockedReason, deviceId, probeKey, baseScopeKey, resetEpoch]);

  const retainedDuringRenewal =
    !device &&
    !liveConnected &&
    directoryStatus === 'loading' &&
    !blockedReason &&
    checked !== null &&
    checked.deviceId === deviceId &&
    checked.resetEpoch === resetEpoch;
  const keepingFailureDuringBgRetry =
    !blockedReason &&
    attemptState.background &&
    baseScopeKey !== null &&
    checked?.baseScopeKey === baseScopeKey &&
    checked.key !== probeKey &&
    checked.reason !== null;
  const matchedChecked =
    probeKey !== null && checked?.key === probeKey
      ? checked
      : retainedDuringRenewal || keepingFailureDuringBgRetry
        ? checked
        : null;
  const reason = blockedReason ?? matchedChecked?.reason ?? null;
  const retryable =
    !blockedReason &&
    matchedChecked !== null &&
    RETRYABLE_PROBE_REASONS.has(matchedChecked.reason ?? '');
  const autoRetryArmed =
    !blockedReason &&
    probeKey !== null &&
    checked?.key === probeKey &&
    checked.autoRetryable;
  const reconnectListenActive = retryable && baseScopeKey !== null;

  useEffect(() => {
    if (!reconnectListenActive || !baseScopeKey) return;
    if (autoRetryRef.current.key !== baseScopeKey) {
      autoRetryRef.current = { key: baseScopeKey, count: 0 };
      pendingReconnectRef.current = false;
    }
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let windowHidden = isWindowHidden();
    const isHidden = () =>
      windowHidden || (typeof document !== 'undefined' && document.hidden);
    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    const armTimer = () => {
      if (!autoRetryArmed || disposed || timer !== undefined) return;
      if (autoRetryRef.current.count >= AUTO_RETRY_DELAYS_MS.length) return;
      if (isHidden()) return;
      const delay = AUTO_RETRY_DELAYS_MS[autoRetryRef.current.count];
      timer = setTimeout(() => {
        timer = undefined;
        if (disposed || isHidden()) return;
        autoRetryRef.current.count += 1;
        setAttemptState((value) => ({ count: value.count + 1, background: true }));
      }, delay);
    };
    const triggerReconnectRetry = () => {
      if (disposed) return;
      clearTimer();
      autoRetryRef.current = { key: baseScopeKey, count: 0 };
      if (isHidden()) {
        pendingReconnectRef.current = true;
        return;
      }
      pendingReconnectRef.current = false;
      setAttemptState((value) => ({ count: value.count + 1, background: true }));
    };
    const syncVisibility = () => {
      if (disposed) return;
      if (isHidden()) {
        clearTimer();
        return;
      }
      if (pendingReconnectRef.current) {
        triggerReconnectRetry();
        return;
      }
      armTimer();
    };
    if (!isHidden() && pendingReconnectRef.current) {
      triggerReconnectRetry();
    } else {
      armTimer();
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', syncVisibility);
    }
    const offWindowHidden = window.electronAPI?.onWindowHiddenChange?.((hidden) => {
      windowHidden = hidden;
      syncVisibility();
    });
    const offStatus = window.electronAPI?.deviceLink?.onStatusChanged?.((payload) => {
      const changedId = payload.dataPathChangedDeviceId;
      if (changedId) {
        if (changedId !== deviceId) return;
        if (payload.status === 'online' || payload.directDataDeviceIds?.includes(deviceId)) {
          triggerReconnectRetry();
        }
        return;
      }
      if (payload.status === 'online') triggerReconnectRetry();
    });
    const offReopened = window.electronAPI?.deviceLink?.onPeerLinkReopened?.((event) => {
      if (event.deviceId === deviceId) triggerReconnectRetry();
    });
    return () => {
      disposed = true;
      clearTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', syncVisibility);
      }
      offWindowHidden?.();
      offStatus?.();
      offReopened?.();
    };
  }, [reconnectListenActive, autoRetryArmed, baseScopeKey, deviceId]);

  return {
    checking: !reason && matchedChecked === null,
    available: !blockedReason && matchedChecked !== null && matchedChecked.reason === null,
    reason,
    retryable,
    retry,
    markUnavailable: (error: unknown) => {
      if (!probeKey || !baseScopeKey) return;
      autoRetryRef.current = { key: baseScopeKey, count: 0 };
      pendingReconnectRef.current = false;
      const nextReason = remoteDesktopAvailabilityError(error);
      const next = {
        deviceId,
        key: probeKey,
        baseScopeKey,
        resetEpoch,
        reason: nextReason,
        autoRetryable: RETRYABLE_PROBE_REASONS.has(nextReason) && !isNonAutoRetryableError(error),
      };
      checkedRef.current = next;
      setChecked(next);
    },
  };
}
