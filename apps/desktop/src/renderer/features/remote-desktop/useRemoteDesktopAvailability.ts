import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { isSharedTaskPeer } from '@cindy/device-link';
import { isMobilePlatform } from '@cindy/maker-shared/device-list';
import { isWindowHidden } from '@/lib/hiddenAnimationGate';
import {
  getDataOwnerGeneration,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { useRemoteDevices } from '@/features/device-link/remoteProjectsStore';
import {
  useDeviceLinkDeviceList,
  useDeviceLinkDeviceListRequestState,
} from '@/features/device-link/useDeviceLinkDeviceList';
import { revokedDevicesStore } from '@/features/device-link/revokedDevicesStore';
import { unresponsiveDevicesStore } from '@/features/device-link/unresponsiveDevicesStore';
import {
  CHECK_FAILED,
  getRemoteDesktopProbeHub,
  OFFLINE,
  remoteDesktopAvailabilityError,
  remoteDesktopProbeFingerprint,
  remoteDesktopUnavailableReason,
  RETRYABLE_PROBE_REASONS,
  type CachedRemoteDesktopCapabilities,
} from './remoteDesktopProbeCache';

export { remoteDesktopAvailabilityError, remoteDesktopUnavailableReason };

const AUTO_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 30_000] as const;

function subscribeInert(): () => void {
  return () => {};
}

function getNullCapabilities(): CachedRemoteDesktopCapabilities | null {
  return null;
}

function getZeroEpoch(): number {
  return 0;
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
  const present = !!device || liveConnected;
  const owner = useSyncExternalStore(
    subscribeDataOwnerGeneration,
    getDataOwnerGeneration,
    getDataOwnerGeneration,
  );
  const fingerprint =
    present && !blockedReason ? remoteDesktopProbeFingerprint(device ?? {}) : null;
  const api = typeof window !== 'undefined' ? window.electronAPI?.deviceLink : undefined;
  const hub = useMemo(() => getRemoteDesktopProbeHub(api), [api, owner]);
  const cached = useSyncExternalStore(
    hub?.subscribe ?? subscribeInert,
    () => hub?.getCachedCapabilities(deviceId) ?? getNullCapabilities(),
    getNullCapabilities,
  );
  const resetEpoch = useSyncExternalStore(
    hub?.subscribe ?? subscribeInert,
    () => hub?.getResetEpoch(deviceId) ?? getZeroEpoch(),
    getZeroEpoch,
  );
  const baseScopeKey =
    fingerprint !== null ? `${deviceId}\0${fingerprint}\0${resetEpoch}` : null;
  const [attemptState, setAttemptState] = useState({ count: 0, background: false });
  const autoRetryRef = useRef({ key: '', count: 0 });
  const pendingReconnectRef = useRef(false);
  const retriedEntryRef = useRef<CachedRemoteDesktopCapabilities | null>(null);
  const lastFailureRef = useRef<CachedRemoteDesktopCapabilities | null>(null);
  if (autoRetryRef.current.key !== (baseScopeKey ?? '')) {
    autoRetryRef.current = { key: baseScopeKey ?? '', count: 0 };
    pendingReconnectRef.current = false;
  }
  const retry = useCallback(() => {
    pendingReconnectRef.current = false;
    if (hub) hub.invalidateDevice(deviceId);
    setAttemptState((value) => ({ count: value.count + 1, background: false }));
  }, [hub, deviceId]);

  useEffect(() => {
    if (!hub) return;
    if (blockedReason) {
      hub.invalidateDevice(deviceId);
      return;
    }
    if (!fingerprint) return;
    const currentCached = hub.getCachedCapabilities(deviceId);
    const fresh =
      currentCached !== null &&
      currentCached.fingerprint === fingerprint &&
      currentCached.resetEpoch === hub.getResetEpoch(deviceId);
    const backgroundRetry =
      fresh &&
      attemptState.background &&
      currentCached.reason !== null &&
      currentCached === retriedEntryRef.current;
    if (fresh && !backgroundRetry) return;
    let current = true;
    void Promise.resolve().then(() => {
      if (!current) return;
      void hub.probeCapabilities(deviceId, fingerprint, backgroundRetry ? { force: true } : undefined);
    });
    return () => {
      current = false;
    };
  }, [hub, blockedReason, deviceId, fingerprint, resetEpoch, attemptState]);

  const freshChecked =
    fingerprint !== null &&
    cached !== null &&
    cached.fingerprint === fingerprint &&
    cached.resetEpoch === resetEpoch
      ? cached
      : null;
  if (freshChecked) {
    if (freshChecked.reason === null) {
      lastFailureRef.current = null;
      if (autoRetryRef.current.count !== 0 || pendingReconnectRef.current) {
        autoRetryRef.current = { key: baseScopeKey ?? '', count: 0 };
        pendingReconnectRef.current = false;
      }
    } else {
      lastFailureRef.current = freshChecked;
    }
  }
  const retainedDuringRenewal =
    !device &&
    !liveConnected &&
    directoryStatus === 'loading' &&
    !blockedReason &&
    cached !== null &&
    cached.deviceId === deviceId &&
    cached.resetEpoch === resetEpoch;
  const lastFailure = lastFailureRef.current;
  const keepingFailureDuringBgRetry =
    !blockedReason &&
    attemptState.background &&
    freshChecked === null &&
    lastFailure !== null &&
    lastFailure.deviceId === deviceId &&
    lastFailure.fingerprint === fingerprint &&
    lastFailure.resetEpoch === resetEpoch;
  const matchedChecked = freshChecked
    ?? (retainedDuringRenewal ? cached : keepingFailureDuringBgRetry ? lastFailure : null);
  const reason = blockedReason ?? matchedChecked?.reason ?? null;
  const retryable =
    !blockedReason &&
    matchedChecked !== null &&
    RETRYABLE_PROBE_REASONS.has(matchedChecked.reason ?? '');
  const autoRetryArmed =
    !blockedReason &&
    freshChecked !== null &&
    freshChecked !== retriedEntryRef.current &&
    freshChecked.autoRetryable;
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
    const startBackgroundRetry = () => {
      retriedEntryRef.current = hub?.getCachedCapabilities(deviceId) ?? null;
      setAttemptState((value) => ({ count: value.count + 1, background: true }));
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
        startBackgroundRetry();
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
      startBackgroundRetry();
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
  }, [reconnectListenActive, autoRetryArmed, baseScopeKey, deviceId, hub]);

  return {
    checking: !reason && matchedChecked === null,
    available: !blockedReason && matchedChecked !== null && matchedChecked.reason === null,
    reason,
    retryable,
    retry,
    markUnavailable: (error: unknown) => {
      if (!hub || !matchedChecked) return;
      if (baseScopeKey) autoRetryRef.current = { key: baseScopeKey, count: 0 };
      pendingReconnectRef.current = false;
      hub.markCapabilitiesUnavailable(matchedChecked, error);
    },
  };
}
