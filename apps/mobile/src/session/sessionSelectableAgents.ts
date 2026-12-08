import { useEffect, useRef, useState } from 'react';

const SESSION_SWITCH_AGENT_KINDS = ['claude-code', 'codex', 'pi', 'antigravity'] as const;

export function sessionSwitchAgentKinds<K extends string>(
  available: ReadonlySet<string> | null,
  current: K,
  allowAntigravity = false,
): Array<K | (typeof SESSION_SWITCH_AGENT_KINDS)[number]> {
  const kinds: Array<K | (typeof SESSION_SWITCH_AGENT_KINDS)[number]> = SESSION_SWITCH_AGENT_KINDS
    .filter((kind) => (kind !== 'antigravity' || (allowAntigravity && available?.has(kind)) || kind === current)
      && (!available || kind === current || available.has(kind)));
  return kinds.includes(current) ? kinds : [current, ...kinds];
}

export function useSelectableAgentKinds(
  deviceId: string | undefined,
  active: boolean,
  listAvailableAgents: () => Promise<unknown>,
  onAgentsChanged: (listener: (deviceId: string) => void) => () => void,
): ReadonlySet<string> | null {
  const [available, setAvailable] = useState<ReadonlySet<string> | null>(null);
  const [nonce, setNonce] = useState(0);
  const listRef = useRef(listAvailableAgents);
  listRef.current = listAvailableAgents;

  useEffect(() => {
    if (!deviceId || !active) return;
    return onAgentsChanged((changed) => {
      if (changed === deviceId) setNonce((value) => value + 1);
    });
  }, [deviceId, active, onAgentsChanged]);

  useEffect(() => {
    if (!deviceId || !active) {
      setAvailable(null);
      return;
    }
    let cancelled = false;
    listRef.current()
      .then((agents) => {
        if (cancelled || !Array.isArray(agents)) return;
        setAvailable(new Set(agents.filter((agent): agent is string => typeof agent === 'string')));
      })
      .catch(() => {
      });
    return () => {
      cancelled = true;
    };
  }, [deviceId, active, nonce]);

  return available;
}
