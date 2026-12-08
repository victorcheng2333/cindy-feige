const STORAGE_KEY_PREFIX = 'userPrompt.value';
const LEGACY_STORAGE_KEY = STORAGE_KEY_PREFIX;
const MAIN_MIGRATION_KEY_PREFIX = 'userPrompt.mainMigrationV1';
let activeOwnerId: string | null = null;
let localWriteRevision = 0;

function storageKey(): string {
  return `${STORAGE_KEY_PREFIX}.${activeOwnerId ?? 'signed-out'}`;
}

function mainMigrationKey(): string {
  return `${MAIN_MIGRATION_KEY_PREFIX}.${activeOwnerId ?? 'signed-out'}`;
}

function migrateLegacyPrompt(ownerId: string): void {
  try {
    const scopedKey = `${STORAGE_KEY_PREFIX}.${ownerId}`;
    if (localStorage.getItem(scopedKey) !== null) return;
    const legacyValue = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyValue === null) return;
    localStorage.setItem(scopedKey, legacyValue);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
  }
}

function hasCompletedMainMigration(): boolean {
  try {
    return localStorage.getItem(mainMigrationKey()) === '1';
  } catch {
    return false;
  }
}

function markMainMigrationCompleted(): void {
  try {
    localStorage.setItem(mainMigrationKey(), '1');
  } catch {
  }
}

function writeMirror(next: string): void {
  localWriteRevision += 1;
  try {
    localStorage.setItem(storageKey(), next);
  } catch {
  }
  subscribers.forEach((cb) => cb(next));
}

export function setUserPromptOwner(ownerId: string | null): void {
  if (activeOwnerId === ownerId) return;
  activeOwnerId = ownerId;
  if (ownerId) migrateLegacyPrompt(ownerId);
  const value = getUserPrompt();
  subscribers.forEach((cb) => cb(value));
}

type Subscriber = (value: string) => void;
const subscribers = new Set<Subscriber>();

export function getUserPrompt(): string {
  try {
    const raw = localStorage.getItem(storageKey());
    return typeof raw === 'string' ? raw : '';
  } catch {
    return '';
  }
}

export function setUserPrompt(next: string): void {
  writeMirror(next);
  try {
    void window.electronAPI?.maker?.userPromptSet?.(next)?.catch(() => undefined);
  } catch {
  }
}

export async function saveUserPrompt(next: string): Promise<void> {
  const persisted = window.electronAPI?.maker?.userPromptSet
    ? (await window.electronAPI.maker.userPromptSet(next)).value
    : next;
  markMainMigrationCompleted();
  writeMirror(persisted);
}

export async function bootstrapUserPromptFromMain(): Promise<void> {
  const api = window.electronAPI?.maker;
  if (!api?.userPromptGet) return;
  const revisionAtStart = localWriteRevision;
  const ownerAtStart = activeOwnerId;
  try {
    let state = await api.userPromptGet();
    if (localWriteRevision !== revisionAtStart || activeOwnerId !== ownerAtStart) return;
    const localValue = getUserPrompt();
    if (!state.isCustomized && !state.value && localValue.length > 0 && !hasCompletedMainMigration() && api.userPromptMigrateLegacy) {
      state = await api.userPromptMigrateLegacy(localValue);
      if (localWriteRevision !== revisionAtStart || activeOwnerId !== ownerAtStart) return;
    }
    markMainMigrationCompleted();
    if (getUserPrompt() !== state.value) {
      writeMirror(state.value);
    }
  } catch {
  }
}

export function subscribeUserPrompt(cb: Subscriber): () => void {
  subscribers.add(cb);

  const storageHandler = (e: StorageEvent) => {
    if (e.key !== storageKey()) return;
    localWriteRevision += 1;
    cb(getUserPrompt());
  };
  window.addEventListener('storage', storageHandler);

  return () => {
    subscribers.delete(cb);
    window.removeEventListener('storage', storageHandler);
  };
}
