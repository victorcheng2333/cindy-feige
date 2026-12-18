import { describe, expect, it } from 'vitest';
import { presentPluginTaskMessages } from '../pluginTaskWorkPresentation.js';

describe('presentPluginTaskMessages', () => {
  it('projects localized tool labels without leaking raw command lines', () => {
    const items = presentPluginTaskMessages([
      {
        id: 'u1',
        role: 'user',
        content: 'Run tests',
        createdAt: 1000,
      },
      {
        id: 't1',
        role: 'tool_use',
        toolUseId: 'call-read',
        content: { toolName: 'Read', input: { file_path: '/repo/src/WorkGroupBlock.tsx' } },
        createdAt: 1100,
      },
      {
        id: 'r1',
        role: 'tool_result',
        toolUseId: 'call-read',
        content: 'export function WorkGroupBlock() {}',
        createdAt: 1200,
      },
      {
        id: 't2',
        role: 'tool_use',
        toolUseId: 'call-cmd-desc',
        content: {
          toolName: 'Bash',
          input: {
            command: 'SECRET_TOKEN=abc123 pnpm --filter desktop test',
            description: 'Run the unit tests',
          },
        },
        createdAt: 1300,
      },
      {
        id: 't3',
        role: 'tool_use',
        toolUseId: 'call-cmd-raw',
        content: {
          toolName: 'Bash',
          input: {
            command: 'curl -H "Authorization: Bearer super-secret" https://internal.example/api',
          },
        },
        createdAt: 1400,
      },
    ]);

    expect(items[0]?.work).toBeUndefined();
    expect(items[1]?.work).toEqual({
      label: '读取 WorkGroupBlock.tsx',
      kind: 'read',
      state: 'completed',
    });
    expect(items[2]?.work).toEqual({ state: 'completed' });
    expect(items[3]?.work).toEqual({
      label: 'Run the unit tests',
      kind: 'run',
    });
    expect(JSON.stringify(items[3]?.work)).not.toContain('SECRET_TOKEN');
    expect(items[4]?.work).toMatchObject({ kind: 'run' });
    expect(JSON.stringify(items[4]?.work)).not.toContain('super-secret');
  });

  it('marks error and empty tool results and extracts thinking phase titles', () => {
    const items = presentPluginTaskMessages([
      {
        id: 'th1',
        role: 'thinking',
        content: { text: '**先检查插件消息协议**\n看看 readMessages 返回字段。', durationMs: 2400 },
        createdAt: 2000,
      },
      {
        id: 'th2',
        role: 'thinking',
        content: { text: 'hidden', isRedacted: true, durationMs: 1500 },
        createdAt: 2100,
      },
      {
        id: 't-fail',
        role: 'tool_use',
        toolUseId: 'call-fail',
        content: { toolName: 'Bash', input: { command: 'pnpm test', description: 'Run tests' } },
        createdAt: 2200,
      },
      {
        id: 'r-fail',
        role: 'tool_result',
        toolUseId: 'call-fail',
        content: '<tool_use_error>Exit code 1</tool_use_error>',
        createdAt: 2300,
      },
      {
        id: 't-empty',
        role: 'tool_use',
        toolUseId: 'call-empty',
        content: { toolName: 'Grep', input: { pattern: 'nonexistent' } },
        createdAt: 2400,
      },
      {
        id: 'r-empty',
        role: 'tool_result',
        toolUseId: 'call-empty',
        content: '   ',
        createdAt: 2500,
      },
      {
        id: 't-nameless',
        role: 'tool_use',
        toolUseId: 'call-nameless',
        content: { toolUseId: 'call-nameless' },
        createdAt: 2600,
      },
    ]);

    expect(items[0]?.work).toEqual({
      title: '先检查插件消息协议',
      durationMs: 2400,
    });
    expect(items[1]?.work).toBeUndefined();
    expect(items[2]?.work).toEqual({
      label: 'Run tests',
      kind: 'run',
      state: 'error',
    });
    expect(items[3]?.work).toEqual({ state: 'error' });
    expect(items[4]?.work).toEqual({
      label: '搜索 nonexistent',
      kind: 'find',
      state: 'empty',
    });
    expect(items[5]?.work).toEqual({ state: 'empty' });
    expect(items[6]?.work).toBeUndefined();
  });

  it('classifies browser MCP calls as browse so sidepanel can preserve fine-grained page wording', () => {
    const items = presentPluginTaskMessages([
      {
        id: 't-browser',
        role: 'tool_use',
        toolUseId: 'call-b1',
        content: { toolName: 'mcp__cindy_browser__call_tool', input: { name: 'browser', args: { action: 'snapshot' } } },
        createdAt: 3000,
      },
    ]);

    expect(items[0]?.work).toMatchObject({ kind: 'browse' });
  });
});
