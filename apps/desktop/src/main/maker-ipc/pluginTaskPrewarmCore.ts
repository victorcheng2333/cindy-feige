export interface PluginTaskPrewarmDeps<CreateOptsT> {
  isLive(taskId: string): boolean;
  withSendLock<T>(taskId: string, fn: () => Promise<T>): Promise<T>;
  pendingSwitchRevision(taskId: string): number | undefined | null;
  hasPendingSwitch(taskId: string): boolean;
  applyPendingSwitch(taskId: string, expectedRevision: number | undefined): Promise<void>;
  readCreateOpts(taskId: string): Promise<CreateOptsT | null>;
  requestPrewarm(taskId: string, createOpts: CreateOptsT): Promise<unknown>;
  assertCurrent(): void;
  log?: { warn(message: string, fields?: Record<string, unknown>): void };
}

export async function prewarmPluginTaskSession<CreateOptsT>(
  deps: PluginTaskPrewarmDeps<CreateOptsT>,
  taskId: string,
): Promise<boolean> {
  if (deps.isLive(taskId)) return false;
  const createOpts = await deps.withSendLock(taskId, async () => {
    deps.assertCurrent();
    if (deps.isLive(taskId)) return null;
    if (deps.hasPendingSwitch(taskId)) {
      await deps.applyPendingSwitch(taskId, deps.pendingSwitchRevision(taskId) ?? undefined);
      deps.assertCurrent();
      if (deps.hasPendingSwitch(taskId) || deps.isLive(taskId)) return null;
    }
    return deps.readCreateOpts(taskId);
  });
  if (!createOpts) return false;
  deps.assertCurrent();
  void Promise.resolve()
    .then(() => deps.requestPrewarm(taskId, createOpts))
    .catch((error: unknown) => deps.log?.warn('plugin task prewarm failed', {
      taskId,
      error: error instanceof Error ? error.message : String(error),
    }));
  return true;
}
