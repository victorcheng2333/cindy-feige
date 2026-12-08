const FRESH_MS = 1_500;
const MAX_REMEMBERED = 100;

const sentAt = new Map<string, number>();
const played = new Set<string>();

function remember<T>(collection: Map<string, T> | Set<string>, key: string): void {
  if (collection.size <= MAX_REMEMBERED) return;
  const oldest = collection.keys().next().value;
  if (oldest !== undefined && oldest !== key) collection.delete(oldest);
}

export function noteLocalSendEntrance(clientId: string, now = performance.now()): void {
  sentAt.delete(clientId);
  sentAt.set(clientId, now);
  remember(sentAt, clientId);
}

export function shouldPlayLocalSendEntrance(
  clientId: string | null | undefined,
  now = performance.now(),
): boolean {
  if (!clientId || played.has(clientId)) return false;
  const at = sentAt.get(clientId);
  return at !== undefined && now - at < FRESH_MS;
}

export function markLocalSendEntrancePlayed(clientId: string): void {
  played.add(clientId);
  remember(played, clientId);
}
