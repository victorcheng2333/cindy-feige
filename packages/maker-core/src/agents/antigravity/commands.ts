/**
 * AntigravityAgent built-in commands — hard-coded allowlist for the `/` menu ('agent-builtin').
 *
 * Desktop sends `/<name> [args]` as the prompt; agy runs the command itself (ACP: commands are
 * invoked by prompt text and advertised in `available_commands_update`). Like Claude Code's list,
 * this is a chosen subset, not everything agy offers. Checked against agy 1.5.20's advertised
 * commands (2026-12-01). Left out on purpose:
 *  - goal, schedule: run autonomous turns and timers outside Cindy's task and turn model;
 *  - plan: overlaps Cindy's own plan mode;
 *  - learn: writes skills into the task's private agy directory, so nothing carries over;
 *  - swarm: marked preview and quota heavy by agy;
 *  - grill-me: relies on agy's `ask_question` tool, which has no Cindy question card;
 *  - browser: needs agy's own browser, not provided to Cindy tasks;
 *  - agy-customizations, antigravity-guide, run-workflow: agy documentation that describes agy's
 *    own settings layout, not how Cindy runs it.
 */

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
