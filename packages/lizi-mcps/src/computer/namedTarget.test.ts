import { describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  matchNamedTarget,
  NAMED_TARGET_DEFAULT_TIMEOUT_MS,
  selectAppWindow,
  takeNamedTargetLocator,
} from './namedTarget.js';
import { createComputerMcpServer } from './server.js';
import type { ComputerMcpDeps } from '../types.js';

const elements = [
  { element_index: 0, element_token: 's1:0', role: 'AXWindow', label: 'Notes' },
  { element_index: 1, element_token: 's1:1', role: 'AXButton', label: 'Save' },
  { element_index: 2, element_token: 's1:2', role: 'AXButton', label: 'Save As…' },
  { element_index: 3, element_token: 's1:3', role: 'AXTextField', title: 'Email' },
  { element_index: 4, element_token: 's1:4', role: 'AXButton', label: 'Delete note' },
  { element_index: 5, element_token: 's1:5', role: 'AXButton', label: 'Delete all' },
];

describe('takeNamedTargetLocator', () => {
  it('splits role/name/nth/timeout_ms from the step arguments', () => {
    expect(takeNamedTargetLocator({ role: 'button', name: ' Save ', value: 'x' })).toEqual({
      locator: { role: 'button', name: 'Save', timeoutMs: NAMED_TARGET_DEFAULT_TIMEOUT_MS },
      args: { value: 'x' },
    });
    expect(takeNamedTargetLocator({ key: 'Return' })).toEqual({ args: { key: 'Return' } });
  });

  it('rejects ambiguous or malformed targeting', () => {
    expect(takeNamedTargetLocator({ name: 'Save', element_token: 's1:1' })).toHaveProperty('error');
    expect(takeNamedTargetLocator({ name: 'Save', x: 3, y: 4 })).toHaveProperty('error');
    expect(takeNamedTargetLocator({ nth: 1 })).toHaveProperty('error');
    expect(takeNamedTargetLocator({ name: '' })).toHaveProperty('error');
    expect(takeNamedTargetLocator({ name: 'Save', timeout_ms: 60_000 })).toHaveProperty('error');
    expect(takeNamedTargetLocator({ name: 'Save', nth: -1 })).toHaveProperty('error');
  });
});

describe('matchNamedTarget', () => {
  const locate = (role?: string, name?: string, nth?: number) =>
    matchNamedTarget(elements, { ...(role ? { role } : {}), ...(name ? { name } : {}), ...(nth !== undefined ? { nth } : {}), timeoutMs: 0 });

  it('prefers an exact label over substrings and matches roles with or without the AX prefix', () => {
    expect(locate('button', 'save')).toMatchObject({ kind: 'found', elementToken: 's1:1' });
    expect(locate('AXTextField', 'Email')).toMatchObject({ kind: 'found', elementToken: 's1:3' });
    expect(locate('text field', 'email')).toMatchObject({ kind: 'found', elementToken: 's1:3' });
  });

  it('never guesses between several matches unless nth picks one', () => {
    const ambiguous = locate('button', 'delete');
    expect(ambiguous).toMatchObject({ kind: 'ambiguous', total: 2 });
    expect(ambiguous.kind === 'ambiguous' && ambiguous.candidates.map((c) => c.element_index)).toEqual([4, 5]);
    expect(locate('button', 'delete', 1)).toMatchObject({ kind: 'found', elementToken: 's1:5' });
    expect(locate('button', 'delete', 5)).toEqual({ kind: 'missing' });
  });

  it('skips window containers when no role is given and reports missing targets', () => {
    expect(locate(undefined, 'Notes')).toEqual({ kind: 'missing' });
    expect(locate('checkbox', 'Save')).toEqual({ kind: 'missing' });
  });
});

describe('selectAppWindow', () => {
  const windows = [
    { pid: 10, window_id: 1, app_name: 'Notes', title: 'Groceries', is_on_screen: true },
    { pid: 10, window_id: 2, app_name: 'Notes', title: 'Work', is_on_screen: true },
    { pid: 10, window_id: 3, app_name: 'Notes', title: 'Hidden', is_on_screen: false },
    { pid: 20, window_id: 4, app_name: 'Safari', title: 'Docs', is_on_screen: true, process: { name: 'Safari' } },
  ];

  it('picks the only visible window of an app, narrowing by title when needed', () => {
    expect(selectAppWindow(windows, 'safari')).toEqual({ kind: 'found', pid: 20, windowId: 4 });
    expect(selectAppWindow(windows, 'Notes', 'work')).toEqual({ kind: 'found', pid: 10, windowId: 2 });
  });

  it('refuses to guess between windows and lists what is visible when nothing matches', () => {
    expect(selectAppWindow(windows, 'Notes')).toMatchObject({ kind: 'ambiguous', candidates: [{ window_id: 1 }, { window_id: 2 }] });
    expect(selectAppWindow(windows, 'Notes', 'Hidden')).toMatchObject({ kind: 'missing', apps: ['Notes', 'Safari'] });
  });
});

function textPayload(result: unknown): Record<string, unknown> {
  const content = (result as { content: Array<{ text?: string }> }).content;
  return JSON.parse(content[0]!.text!) as Record<string, unknown>;
}

async function harness(callTool: ComputerMcpDeps['callTool'], sessionId: string) {
  const server = createComputerMcpServer({ getStatus: vi.fn(), callTool }, { sessionId });
  const [clientTx, serverTx] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'named-target-test', version: '0.0.0' });
  await Promise.all([server.connect(serverTx), client.connect(clientTx)]);
  return {
    runSteps: async (args: Record<string, unknown>) =>
      textPayload(await client.callTool({ name: 'call_tool', arguments: { name: 'run_steps', args } })),
    cleanup: async () => {
      await client.close();
      await server.close();
    },
  };
}

function driver(readElements: () => unknown[]) {
  return vi.fn(async (name: string, _args?: Record<string, unknown>) => {
    if (name === 'list_windows') {
      return { windows: [{ pid: 10, window_id: 1, app_name: 'Notes', title: 'Groceries', is_on_screen: true }] };
    }
    if (name === 'get_window_state') {
      return { snapshot_id: 's1', tree_markdown: '- [0] AXWindow "Notes"', elements: readElements() };
    }
    return { effect: 'confirmed' };
  });
}

describe('run_steps named targets', () => {
  it('finds the window by app and clicks a button by name without a prior read', async () => {
    const callTool = driver(() => elements);
    const h = await harness(callTool, 'named-click');
    try {
      const batch = await h.runSteps({ app: 'Notes', steps: [{ tool: 'click', args: { role: 'button', name: 'Save' } }] });
      expect(batch).toMatchObject({ ok: true, data: { pid: 10, window_id: 1, succeeded: 1, steps: [{ ok: true, target: { element_index: 1, role: 'AXButton', label: 'Save' } }] } });
      expect(callTool.mock.calls.map(([name]) => name)).toEqual(['list_windows', 'get_window_state', 'click']);
      expect(callTool.mock.calls[1]![1]).toMatchObject({ pid: 10, window_id: 1, query: 'Save', include_screenshot: false });
      expect(callTool.mock.calls[2]![1]).toMatchObject({ pid: 10, window_id: 1, element_token: 's1:1' });
    } finally {
      await h.cleanup();
    }
  });

  it('sends nothing when the name is ambiguous or never appears', async () => {
    const callTool = driver(() => elements);
    const h = await harness(callTool, 'named-refuse');
    try {
      expect(await h.runSteps({ pid: 10, window_id: 1, steps: [{ tool: 'click', args: { role: 'button', name: 'Delete' } }] }))
        .toMatchObject({ ok: false, errorCode: 'AMBIGUOUS_TARGET', data: { attempted: 1, succeeded: 0, steps: [{ ok: false, data: { total: 2 } }] } });
      expect(await h.runSteps({ pid: 10, window_id: 1, steps: [{ tool: 'click', args: { name: 'Publish', timeout_ms: 0 } }] }))
        .toMatchObject({ ok: false, errorCode: 'TARGET_NOT_FOUND' });
      expect(callTool.mock.calls.map(([name]) => name)).not.toContain('click');
    } finally {
      await h.cleanup();
    }
  });

  it('keeps an unverified action unknown when a later named step cannot find its target', async () => {
    const callTool = vi.fn(async (name: string) => name === 'get_window_state'
      ? { snapshot_id: 'empty', tree_markdown: 'No targets', elements: [] }
      : { effect: 'unverifiable' });
    const h = await harness(callTool, 'named-partial-delivery');
    try {
      const result = await h.runSteps({ pid: 10, window_id: 1, steps: [
        { press_key: { key: 'Tab' } },
        { click: { name: 'Missing', timeout_ms: 0 } },
      ] });
      expect(result).toMatchObject({
        ok: false, errorCode: 'TARGET_NOT_FOUND', outcome: { status: 'unknown', next_step: 'fresh_state' },
        data: { outcome_unknown: true, unverified_steps: [0], stopped_at_step: 1 },
      });
      expect(callTool.mock.calls.map(([name]) => name)).toEqual(['press_key', 'get_window_state', 'get_window_state']);
    } finally {
      await h.cleanup();
    }
  });

  it('waits for a target that appears after the previous step', async () => {
    let reads = 0;
    const callTool = driver(() => (reads++ === 0 ? elements.slice(0, 1) : elements));
    const h = await harness(callTool, 'named-wait');
    try {
      expect(await h.runSteps({ pid: 10, window_id: 1, steps: [{ tool: 'click', args: { role: 'button', name: 'Save', timeout_ms: 2000 } }] }))
        .toMatchObject({ ok: true });
      expect(callTool.mock.calls.map(([name]) => name)).toEqual(['get_window_state', 'get_window_state', 'click']);
    } finally {
      await h.cleanup();
    }
  });

  it('keeps refusing text input into a password field found by name', async () => {
    const callTool = driver(() => [{ element_index: 7, element_token: 's1:7', role: 'AXSecureTextField', title: 'Password' }]);
    const h = await harness(callTool, 'named-secure');
    try {
      expect(await h.runSteps({ pid: 10, window_id: 1, steps: [{ tool: 'set_value', args: { name: 'Password', value: 'hunter2' } }] }))
        .toMatchObject({ ok: false, errorCode: 'SECURE_FIELD' });
      expect(callTool.mock.calls.map(([name]) => name)).toEqual(['get_window_state']);
    } finally {
      await h.cleanup();
    }
  });

  it('accepts the driver step shapes and skips the post-action wait only before another named step', async () => {
    const callTool = driver(() => elements);
    const h = await harness(callTool, 'named-shapes');
    try {
      expect(await h.runSteps({ app: 'Notes', steps: [
        { tool: 'click', role: 'button', name: 'Save' },
        { click: { role: 'textfield', name: 'Email' } },
        { tool: 'press_key', args: { key: 'Tab' } },
      ] })).toMatchObject({ ok: true, data: { succeeded: 3 } });
      const actions = callTool.mock.calls.filter(([name]) => name === 'click' || name === 'press_key').map(([, args]) => args);
      expect(actions[0]).toMatchObject({ element_token: 's1:1', post_action_wait: 'none' });
      expect(actions[1]).toMatchObject({ element_token: 's1:3' });
      expect(actions[1]).not.toHaveProperty('post_action_wait');
      expect(actions[2]).not.toHaveProperty('post_action_wait');
    } finally {
      await h.cleanup();
    }
  });

  it('accepts up to 16 steps and rejects naming a target on tools that cannot take one', async () => {
    const callTool = driver(() => elements);
    const h = await harness(callTool, 'named-limits');
    try {
      const sixteen = Array.from({ length: 16 }, () => ({ tool: 'press_key', args: { key: 'Tab' } }));
      expect(await h.runSteps({ pid: 10, window_id: 1, steps: sixteen })).toMatchObject({ ok: true, data: { succeeded: 16 } });
      expect(await h.runSteps({ pid: 10, window_id: 1, steps: [...sixteen, { tool: 'press_key', args: { key: 'Tab' } }] }))
        .toMatchObject({ ok: false, errorCode: 'INVALID_ARGS' });
      expect(await h.runSteps({ pid: 10, window_id: 1, steps: [{ tool: 'hotkey', args: { keys: ['cmd', 's'], name: 'Save' } }] }))
        .toMatchObject({ ok: false, errorCode: 'INVALID_ARGS' });
      expect(await h.runSteps({ steps: [{ tool: 'press_key', args: { key: 'Tab' } }] }))
        .toMatchObject({ ok: false, errorCode: 'INVALID_ARGS' });
    } finally {
      await h.cleanup();
    }
  });
});
