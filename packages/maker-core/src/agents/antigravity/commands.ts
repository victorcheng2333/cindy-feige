import type { AgentBuiltinCommand } from '../../types/palette.js';

export const ANTIGRAVITY_AGENT_COMMANDS: AgentBuiltinCommand[] = [
  {
    kind: 'agent-builtin',
    name: 'compact',
    description: 'Compact the conversation now: summarize history to free up the context window.',
  },
  {
    kind: 'agent-builtin',
    name: 'teamwork',
    description: 'Have a team of Agy agents work through a large project. Usage: /teamwork <task>.',
  },
  {
    kind: 'agent-builtin',
    name: 'boost',
    description: "Run a complex task with Agy's Boost multi-agent orchestrator. Usage: /boost <task>.",
  },
];
