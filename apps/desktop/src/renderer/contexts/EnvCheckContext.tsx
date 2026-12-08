import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { isSecondaryWindow } from '@/lib/secondaryWindow';
import { isSidebarWindow } from '@/lib/sidebarWindow';
import type { DownloadProgress } from '../../shared/downloadProgress';

function isDerivedWindow(): boolean {
  return isSecondaryWindow() || isSidebarWindow();
}

export type EnvCheckStatus =
  | 'idle'
  | 'checking_update'
  | 'updating'
  | 'update_done'
  | 'manifest_failed'
  | 'download_failed'
  | 'checking'
  | 'downloading'
  | 'passed'
  | 'failed';

export interface DownloadInfo {
  progress: number;
  speed?: string;
  downloaded?: string;
  total?: string;
  download?: DownloadProgress;
}

export interface EnvCheckContextValue {
  status: EnvCheckStatus;
  result: EnvCheckResult | null;
  downloadProgress: number;
  downloadInfo: DownloadInfo;
  updateVersion?: string;
  step?: 1 | 2 | 3;
  totalSteps?: 2 | 3;
  resetSignal: number;
  checkEnvironment: () => Promise<void>;
}

const EnvCheckContext = createContext<EnvCheckContextValue | null>(null);

export function EnvCheckProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<EnvCheckStatus>(
    isDerivedWindow() ? 'passed' : 'idle',
  );
  const [result, setResult] = useState<EnvCheckResult | null>(null);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloadInfo, setDownloadInfo] = useState<DownloadInfo>({ progress: 0 });
  const [updateVersion] = useState<string | undefined>();
  const [step, setStep] = useState<1 | 2 | 3 | undefined>(undefined);
  const [totalSteps, setTotalSteps] = useState<2 | 3 | undefined>(undefined);
  const [resetSignal, setResetSignal] = useState(0);

  const phase2InFlightRef = useRef(false);
  const callIdRef = useRef(0);

  useEffect(() => {
    const unsubCCD = window.electronAPI.onBinaryDownloadProgress((payload) => {
      if (!payload) return;
      if (!phase2InFlightRef.current) return;
      if (payload.failed === true) {
        setStatus('failed');
        return;
      }
      setStep(payload.step);
      setTotalSteps(payload.totalSteps);
      if (payload.reset === true) {
        setResetSignal((n) => n + 1);
      }
      if (typeof payload.progress === 'number') {
        setDownloadProgress(payload.progress);
        setDownloadInfo({
          progress: payload.progress,
          speed: payload.speed,
          downloaded: payload.downloaded,
          total: payload.total,
          download: payload.download,
        });
        setStatus('downloading');
      }
    });

    return () => {
      unsubCCD();
    };
  }, []);

  const checkEnvironment = useCallback(async () => {
    const thisCallId = ++callIdRef.current;
    setDownloadProgress(0);
    setDownloadInfo({ progress: 0 });

    phase2InFlightRef.current = true;
    setStatus('checking');

    let phase2Passed = false;
    try {
      const res = await window.electronAPI.checkEnvironment();
      setResult(res);
      phase2Passed = res.allPassed;
    } catch {
      if (thisCallId === callIdRef.current) phase2InFlightRef.current = false;
      setStatus('failed');
      return;
    }

    if (thisCallId === callIdRef.current) phase2InFlightRef.current = false;
    if (thisCallId !== callIdRef.current) return;

    setStatus(phase2Passed ? 'passed' : 'failed');
  }, []);

  useEffect(() => {
    if (isDerivedWindow()) return;
    const isDev = import.meta.env.DEV;
    if (isDev) {
      (async () => {
        setStatus('checking');
        try {
          const res = await window.electronAPI.checkEnvironment();
          setResult(res);
          setStatus(res.ripgrep?.status === 'failed' ? 'failed' : 'passed');
        } catch {
          setStatus('passed');
        }
      })();
      return;
    }
    checkEnvironment();
  }, [checkEnvironment]);

  const value = useMemo(
    () => ({ status, result, downloadProgress, downloadInfo, updateVersion, step, totalSteps, resetSignal, checkEnvironment }),
    [status, result, downloadProgress, downloadInfo, updateVersion, step, totalSteps, resetSignal, checkEnvironment],
  );

  return <EnvCheckContext.Provider value={value}>{children}</EnvCheckContext.Provider>;
}

export function EnvCheckGuard({ children }: { children: ReactNode }) {
  const { status } = useEnvCheck();
  if (status !== 'passed') return null;
  return <>{children}</>;
}

export function useEnvCheck(): EnvCheckContextValue {
  const context = useContext(EnvCheckContext);
  if (!context) {
    throw new Error('useEnvCheck must be used within EnvCheckProvider');
  }
  return context;
}
