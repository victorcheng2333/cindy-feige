export const TASK_COMPUTER_ONLY_AGENT_KINDS = [] as const;

export type TaskComputerOnlyAgentKind = (typeof TASK_COMPUTER_ONLY_AGENT_KINDS)[number];

export function runsOnTaskComputerOnly(agentKind: unknown): agentKind is TaskComputerOnlyAgentKind {
  return (TASK_COMPUTER_ONLY_AGENT_KINDS as readonly unknown[]).includes(agentKind);
}

export function canHandOffToTaskComputerOnlyEngine(task: {
  remoteHostId?: string | null;
  orcaRole?: string | null;
  orcaRemoteLead?: unknown;
  source?: string | null;
}): boolean {
  return !task.remoteHostId && !task.orcaRole && !task.orcaRemoteLead
    && (!task.source || task.source === 'desktop' || task.source === 'side-chat' || task.source === 'bot');
}
