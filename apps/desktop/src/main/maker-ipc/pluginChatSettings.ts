import type { PluginTaskRequest, PluginTaskView } from '../../shared/pluginTasks.js';
import type { PluginTaskServiceDeps } from './pluginTaskService.js';
import { PluginTaskError } from './pluginTaskError.js';

export async function configurePluginChat({
  deps, pluginId, request, read, allowed, readGrant, record,
}: {
  deps: PluginTaskServiceDeps;
  pluginId: string;
  request: Extract<PluginTaskRequest, { kind: 'configureChat' }>;
  read(): Promise<PluginTaskView>;
  allowed(mode: unknown, ceiling: unknown): boolean;
  readGrant(grant: string): Promise<string | undefined>;
  record(grant?: string, target?: string): Promise<void>;
}): Promise<PluginTaskView> {
  const { taskId, expectedRevision, imProject, permissionMode } = request;
  if (!deps.resolveImProjectPermission || !deps.moveChat || !deps.changeChatPermission)
    throw new PluginTaskError('HOST_NOT_READY', 'Chat settings unavailable');
  const initial = await read();
  const receipt = await deps.store.get(taskId);
  deps.assertCurrent();
  deps.assertAuthorized(pluginId);
  if (!receipt || receipt.pluginId !== pluginId || !receipt.requestKey.startsWith('browser-chat-'))
    throw new PluginTaskError('TASK_NOT_FOUND', 'Chat task not found');
  const project = await deps.resolveImProjectPermission(pluginId, imProject);
  const previous = JSON.parse(receipt.payload);
  if (initial.status !== 'active' || initial.planModeEnabled || initial.permissionMode === 'plan')
    throw new PluginTaskError('TASK_BUSY', 'Task settings unavailable');
  const mode = permissionMode ?? initial.permissionMode;
  const needsGrant = !allowed(mode, project.permissionMode);
  const grant = needsGrant ? request.permissionGrant ?? (previous.imProject === imProject ? previous.imPermissionGrant : undefined) : undefined;
  const guard = () => {
    deps.assertCurrent();
    deps.assertAuthorized(pluginId);
    project.assertCurrent();
    if (deps.isBusy?.(taskId)) throw new PluginTaskError('TASK_BUSY', 'Wait for the current task to finish');
    const ceiling = deps.readPermissionMode(pluginId);
    if (ceiling !== undefined && !allowed(mode, ceiling))
      throw new PluginTaskError('PERMISSION_DENIED', 'Project permission exceeds plugin dispatch policy');
  };
  const check = async () => {
    const task = await read();
    if (task.status !== 'active' || task.running || task.waitingForUser || task.planModeEnabled)
      throw new PluginTaskError('TASK_BUSY', 'Wait for the current task to finish');
    if (task.revision !== expectedRevision || task.workspaceKind !== initial.workspaceKind)
      throw new PluginTaskError('STALE_REVISION', 'Task settings changed');
    if (needsGrant && (!grant || !allowed(mode, await readGrant(grant))))
      throw new PluginTaskError('CONFIRMATION_REQUIRED', 'Confirm this looser permission in Cindy first');
    guard();
  };
  await check();
  if (!project.matches(initial)) {
    if (permissionMode) throw new PluginTaskError('PROJECT_MISMATCH', 'Task settings changed');
    if (!previous.imProject && initial.workspaceKind === 'dialogue') await record(undefined, 'chat');
    const result = await deps.moveChat(taskId, project.workingDir ?? null, guard, check);
    if (!result.ok) throw new PluginTaskError('PROJECT_UNAVAILABLE', 'Project unavailable');
  } else if (permissionMode && initial.permissionMode !== permissionMode) {
    await deps.changeChatPermission(taskId, permissionMode, check);
  }
  const updated = await read();
  guard();
  if (!project.matches(updated) || updated.permissionMode !== mode)
    throw new PluginTaskError('PROJECT_MISMATCH', 'Task settings changed');
  await record(grant);
  return updated;
}
