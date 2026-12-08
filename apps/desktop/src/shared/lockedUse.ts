export interface LockedUseState {
  available: boolean;
  enabled: boolean;
  needsSetup?: boolean;
  accessibility: 'granted' | 'missing' | 'unknown';
  paused: boolean;
  error?: 'cancelled' | 'password' | 'unavailable';
}

export const LOCKED_USE_GET_STATE_CHANNEL = 'locked-use:get-state';
export const LOCKED_USE_SET_ENABLED_CHANNEL = 'locked-use:set-enabled';
