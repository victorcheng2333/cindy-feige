import { PluginWriteAccessGate as RecoveryGate, type RecoveryObservation } from './pluginWriteRecoveryCore.js';
import { desktopTaskWriter } from './pluginTaskWriterCore.js';

type Mode = 'acceptEdits' | 'auto' | 'bypassPermissions';
export type PluginWriteAccessRefusal = { granted: false; reason: 'declined' | 'pending' | 'failed'; remembered?: true };

export class PluginWriteAccessGate extends RecoveryGate {
  private readonly refusalState = new Map<string, { identity: string; pending: boolean; declined: boolean }>();

  constructor(readonly writer = desktopTaskWriter) {
    super();
  }

  override async request<T extends { granted: boolean }>(
    key: string,
    identity: string,
    mode: Mode,
    explicit: boolean,
    attempt: () => Promise<T>,
    origin?: RecoveryObservation,
  ): Promise<T | PluginWriteAccessRefusal> {
    const previous = this.refusalState.get(key);
    let invoked = false;
    const state = { identity, pending: true, declined: false };
    const result = await super.request(key, identity, mode, explicit, async () => {
      invoked = true;
      this.refusalState.set(key, state);
      try {
        const outcome = await attempt();
        if (outcome.granted && this.refusalState.get(key) === state) this.refusalState.delete(key);
        else if (!outcome.granted) state.declined = true;
        return outcome;
      } catch (error) {
        if (origin && this.refusalState.get(key) === state) this.refusalState.delete(key);
        throw error;
      } finally {
        state.pending = false;
      }
    }, origin);
    if (invoked) return result as T;
    if (previous?.pending) return { granted: false, reason: 'pending' };
    return { granted: false, reason: previous?.declined ? 'declined' : 'failed', remembered: true };
  }
}
