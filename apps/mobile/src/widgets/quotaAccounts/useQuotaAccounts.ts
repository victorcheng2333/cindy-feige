import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { useDeviceLink } from '@/device-link/DeviceLinkContext';
import {
  claimQuotaAccounts,
  readQuotaAccounts,
  refreshQuotaAccount,
  refreshQuotaAccounts,
  reorderQuotaAccounts,
  subscribeQuotaAccounts,
} from './quotaAccountsStore';

const POLL_INTERVAL_MS = 60_000;

export function useQuotaAccounts(active: boolean) {
  const { user, isAuthenticated, accountGeneration } = useAuth();
  const { invoke, readDeviceList, status } = useDeviceLink();
  const owner = isAuthenticated && user?.id ? `${user.id}:${accountGeneration}` : null;
  const linkRef = useRef({ invoke, readDeviceList });
  linkRef.current = { invoke, readDeviceList };
  const state = useSyncExternalStore(subscribeQuotaAccounts, readQuotaAccounts, readQuotaAccounts);
  const reading = active && status === 'online' && owner !== null;

  useEffect(() => {
    claimQuotaAccounts(owner, user?.id ?? null);
  }, [owner, user?.id]);

  useEffect(() => {
    if (!reading) return;
    void refreshQuotaAccounts(linkRef.current);
    const timer = setInterval(() => void refreshQuotaAccounts(linkRef.current), POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [owner, reading]);

  const refreshAll = useCallback(() => refreshQuotaAccounts(linkRef.current), []);
  const refreshOne = useCallback((id: string) => refreshQuotaAccount(linkRef.current, id), []);
  return { state: state.owner === owner ? state : null, refreshAll, refreshOne, reorder: reorderQuotaAccounts };
}
