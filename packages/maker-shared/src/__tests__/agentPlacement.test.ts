import { describe, expect, it } from 'vitest';
import {
  TASK_COMPUTER_ONLY_AGENT_KINDS,
  canHandOffToTaskComputerOnlyEngine,
  runsOnTaskComputerOnly,
} from '../agentPlacement.js';

describe('agent placement', () => {
  it('lists the engines that only run on the task computer', () => {
    expect(TASK_COMPUTER_ONLY_AGENT_KINDS).toEqual([]);
    expect(runsOnTaskComputerOnly('antigravity')).toBe(false);
    expect(runsOnTaskComputerOnly('claude-code')).toBe(false);
  });

  it('decides from the task location, never from a borrowed Agent runtime device', () => {
    const task = { remoteHostId: null, orcaRole: null, orcaRemoteLead: null, source: 'desktop' };
    expect(canHandOffToTaskComputerOnlyEngine({ ...task, agentDeviceId: 'shared-mac' } as typeof task)).toBe(true);
    expect(canHandOffToTaskComputerOnlyEngine({ ...task, source: 'side-chat' })).toBe(true);
    expect(canHandOffToTaskComputerOnlyEngine({ ...task, source: 'bot' })).toBe(true);
    expect(canHandOffToTaskComputerOnlyEngine({ ...task, source: 'bot', remoteHostId: 'ssh-host' })).toBe(false);
    expect(canHandOffToTaskComputerOnlyEngine({ ...task, remoteHostId: 'ssh-host' })).toBe(false);
    expect(canHandOffToTaskComputerOnlyEngine({ ...task, orcaRole: 'lead' })).toBe(false);
    expect(canHandOffToTaskComputerOnlyEngine({ ...task, source: 'review' })).toBe(false);
  });
});
