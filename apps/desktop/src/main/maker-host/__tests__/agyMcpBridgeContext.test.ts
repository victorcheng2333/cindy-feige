import { describe, expect, it } from 'vitest';
import type { StartSessionOptions } from '@cindy/maker-core';
import { agyMcpBridgeContext } from '../agyMcpBridgeContext';

const mcpPolicy = { mode: 'allowlist', configured: ['docs'], catalog: [{ name: 'docs', available: true }] };
const profile = (projectContext?: boolean) => ({
  botId: 'bot-1', profileVersion: 1,
  skillPolicy: { mode: 'inherit', configured: [], catalog: [] },
  mcpPolicy,
  toolsetPolicy: { mode: 'inherit', configured: [], catalog: [] },
  ...(projectContext ? { projectContext } : {}),
}) as unknown as NonNullable<StartSessionOptions['botRuntimeProfile']>;

describe('Agy tool bridge', () => {
  it('offers the same tools as other engines instead of only the built-in Cindy servers', () => {
    const context = agyMcpBridgeContext({ sessionId: 's1', workingDir: '/work' }, { enabled: true, scopeKey: 'project:/work' });
    expect(context).toMatchObject({ agentKind: 'antigravity', sessionId: 's1', memoryEnabled: true, memoryScopeKey: 'project:/work' });
    expect(context).not.toHaveProperty('allowedServerNames');
    expect(context).not.toHaveProperty('botMcpPolicy');
  });

  it('limits a teammate to the tools its settings allow', () => {
    expect(agyMcpBridgeContext({ workingDir: '/bot', botRuntimeProfile: profile() }, { enabled: true, scopeKey: 'bot:bot-1' }))
      .toMatchObject({ botMcpPolicy: mcpPolicy, memoryScopeKey: 'bot:bot-1' });
    expect(agyMcpBridgeContext({ workingDir: '/bot', botRuntimeProfile: profile(true) }, { enabled: false }))
      .not.toHaveProperty('botMcpPolicy');
  });

  it('marks native lazy MCP sessions for Agy 1.5.26+ and leaves older versions unset', () => {
    expect(agyMcpBridgeContext({ sessionId: 's1', workingDir: '/work' }, { enabled: false }, { nativeLazyMcp: true }))
      .toMatchObject({ antigravityNativeLazyMcp: true });
    expect(agyMcpBridgeContext({ sessionId: 's1', workingDir: '/work' }, { enabled: false }, { nativeLazyMcp: false }))
      .not.toHaveProperty('antigravityNativeLazyMcp');
  });
});
