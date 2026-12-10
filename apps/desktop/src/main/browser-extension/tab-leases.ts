export interface BrowserTabLease {
  readonly taskId: string;
  readonly tabId?: number;
  readonly instanceId: string;
  readonly browser?: string;
  readonly url?: string;
  readonly sites?: readonly string[];
  readonly continues?: boolean;
}

export class BrowserTabLeases {
  private readonly byTask = new Map<string, BrowserTabLease>();

  grant(lease: BrowserTabLease): BrowserTabLease {
    const held = this.byTask.get(lease.taskId);
    const continues = !!held && held.tabId === lease.tabId && held.instanceId === lease.instanceId;
    const { continues: _ignored, ...given } = lease;
    const granted = Object.freeze({ ...given, ...(continues ? { continues: true } : {}) });
    this.byTask.set(lease.taskId, granted);
    return granted;
  }

  get(taskId: string | undefined): BrowserTabLease | undefined {
    return taskId ? this.byTask.get(taskId) : undefined;
  }

  release(taskId: string, instanceId?: string): boolean {
    const lease = this.byTask.get(taskId);
    if (!lease || (instanceId !== undefined && lease.instanceId !== instanceId)) return false;
    return this.byTask.delete(taskId);
  }

  releasePlugin(instanceId: string): void {
    for (const [taskId, lease] of this.byTask)
      if (lease.instanceId === instanceId) this.byTask.delete(taskId);
  }
}

export const browserTabLeases = new BrowserTabLeases();

type TaskPermissionReader = (taskId: string) => string | undefined;
let readTaskPermission: TaskPermissionReader | null = null;

export function setTaskPermissionReader(reader: TaskPermissionReader | null): void {
  readTaskPermission = reader;
}

export function taskPermission(taskId: string | undefined): string | undefined {
  if (!taskId || !readTaskPermission) return undefined;
  try {
    return readTaskPermission(taskId);
  } catch {
    return undefined;
  }
}
