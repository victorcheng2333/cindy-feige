type Mode = 'acceptEdits' | 'auto' | 'bypassPermissions';
export type PluginWriteAccessRefusal = { granted: false; reason: 'declined' | 'pending' | 'failed'; remembered?: true };
export class PluginWriteAccessGate {
  private readonly attempts = new Map<string, { identity: string; mode: Mode; pending: boolean; declined: boolean }>();

  recoverable(key: string, identity: string): Mode | null {
    const state = this.attempts.get(key);
    return state?.identity === identity && !state.pending ? state.mode : null;
  }

  async request<T extends { granted: boolean }>(key: string, identity: string, mode: Mode, explicit: boolean, attempt: () => Promise<T>): Promise<T | PluginWriteAccessRefusal> {
    const previous = this.attempts.get(key);
    if (previous?.pending) return { granted: false, reason: 'pending' };
    if (!explicit && previous?.identity === identity) return { granted: false, reason: previous.declined ? 'declined' : 'failed', remembered: true };
    const state = { identity, mode, pending: true, declined: false };
    this.attempts.set(key, state);
    try {
      const result = await attempt();
      if (result.granted && this.attempts.get(key) === state) this.attempts.delete(key);
      else if (!result.granted) state.declined = true;
      return result;
    } finally {
      state.pending = false;
    }
  }
}
