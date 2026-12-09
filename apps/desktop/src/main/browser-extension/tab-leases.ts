export interface BrowserTabLease {
  readonly taskId: string;
  readonly tabId: number;
  readonly instanceId: string;
  readonly browser?: string;
  readonly url?: string;
}

export class BrowserTabLeases {
  private readonly byTask = new Map<string, BrowserTabLease>();

  grant(lease: BrowserTabLease): BrowserTabLease {
    const granted = Object.freeze({ ...lease });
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
