export const DEFAULT_CONTEXT_WINDOW = 200_000;

export const ANTIGRAVITY_NATIVE_COMPACT_TOKENS = 512_000;

export function antigravityAutoCompactTokens(contextWindow: number): number {
  return contextWindow > 0 ? Math.min(ANTIGRAVITY_NATIVE_COMPACT_TOKENS, contextWindow) : 0;
}

interface ResolveDisplayContextWindowOptions {
  sdkContextWindow: number;
  modelContextWindow?: number;
  verifiedContextWindow?: number | null;
  nativeContextWindow?: number | null;
  nativeContextPending?: boolean;
  runtimeWindowAuthoritative?: boolean;
  allowDefaultWindow?: boolean;
}

export function resolveDisplayContextWindow({
  sdkContextWindow,
  modelContextWindow,
  verifiedContextWindow,
  runtimeWindowAuthoritative = false,
  nativeContextWindow,
  nativeContextPending = false,
  allowDefaultWindow = true,
}: ResolveDisplayContextWindowOptions): number {
  if (runtimeWindowAuthoritative) {
    if (nativeContextPending) return 0;
    return Number.isFinite(nativeContextWindow) && (nativeContextWindow ?? 0) > 0
      ? Math.floor(nativeContextWindow!) : 0;
  }
  if (Number.isFinite(sdkContextWindow) && sdkContextWindow > 0) {
    return Math.floor(sdkContextWindow);
  }
  for (const fallback of [verifiedContextWindow, modelContextWindow]) {
    if (Number.isFinite(fallback) && (fallback ?? 0) > 0) return Math.floor(fallback!);
  }
  return allowDefaultWindow ? DEFAULT_CONTEXT_WINDOW : 0;
}
