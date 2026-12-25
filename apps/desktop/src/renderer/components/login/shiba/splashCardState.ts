import { useEffect, useLayoutEffect, useSyncExternalStore } from 'react';

let splashCardOpen = false;
let loginReserve: number | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setSplashCardOpen(next: boolean) {
  if (splashCardOpen === next) return;
  splashCardOpen = next;
  listeners.forEach((listener) => listener());
}

function setLoginReserve(next: number | null) {
  if (loginReserve === next) return;
  loginReserve = next;
  listeners.forEach((listener) => listener());
}

export function useReportSplashCard(next: boolean): void {
  useEffect(() => {
    setSplashCardOpen(next);
    return () => setSplashCardOpen(false);
  }, [next]);
}

export function useSplashCardOpen(): boolean {
  return useSyncExternalStore(subscribe, () => splashCardOpen);
}

export function useReportLoginReserve(next: number): void {
  useLayoutEffect(() => {
    setLoginReserve(next);
    return () => setLoginReserve(null);
  }, [next]);
}

export function useLoginReserve(): number | null {
  return useSyncExternalStore(subscribe, () => loginReserve);
}
