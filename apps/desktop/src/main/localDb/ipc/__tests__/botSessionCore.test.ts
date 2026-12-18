import { describe, expect, it } from 'vitest';
import { botSessionAgentKind, botSessionRouteFields } from '../botSessionCore.js';

describe('teammate main conversation engine', () => {
  it('opens an Agy teammate as an Agy task with its own model source', () => {
    const route = { harness: 'antigravity' as const, model: 'gemini-4-neon', providerId: 'antigravity', effort: 'high', fastMode: false };
    expect(botSessionAgentKind(route)).toBe('antigravity');
    expect(botSessionRouteFields({ permissions: 'ask' }, route)).toMatchObject({
      agentKind: 'antigravity', model: 'gemini-4-neon', providerId: 'antigravity', fastMode: false, agentDeviceId: null,
      permissionMode: 'ask',
    });
  });

  it('keeps unknown engines on Claude Code', () => {
    expect(botSessionAgentKind({ harness: 'cursor' })).toBe('cc');
    expect(botSessionAgentKind({})).toBe('cc');
  });
});
