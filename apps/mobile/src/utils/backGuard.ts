import type { useRouter } from 'expo-router';

type Router = ReturnType<typeof useRouter>;

export function goBackGuarded(router: Router, fallback: Parameters<Router['replace']>[0] = '/'): void {
  const canGoBack = (router as { canGoBack?: () => boolean }).canGoBack?.() === true;
  if (canGoBack) {
    router.back();
    return;
  }
  router.replace(fallback);
}

export interface StackStateLike<T extends { name: string } = { key?: string; name: string; params?: object }> {
  index: number;
  routes: readonly T[];
  routeNames?: readonly string[];
  key?: string;
  type?: string;
  routeKeySeq?: number;
  stale?: boolean;
}

export function coldStartWithHomeUnderneath<T extends { name: string }>(
  state: StackStateLike<T> | undefined,
  expectedRouteName: string,
) {
  if (!state || state.index !== 0 || state.routes.length !== 1) return null;
  const current = state.routes[0];
  if (!current || current.name !== expectedRouteName) return null;
  if (state.routeNames && !state.routeNames.includes('index')) return null;
  return {
    ...state,
    stale: false as const,
    index: 1,
    routes: [{ name: 'index' }, current],
  };
}
