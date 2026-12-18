import { describe, expect, it } from 'vitest';
import { isLocalAgyRouteOffered } from '../agyRouteAvailability';

const agy = (patch: Record<string, unknown> = {}) => ({
  id: 'antigravity', connected: true, suspended: false,
  models: { antigravity: [{ id: 'gemini-4-neon' }, { id: 'retired', disabled: true }] },
  ...patch,
}) as never;

describe('Agy as a scheduled fallback', () => {
  const route = { providerId: 'antigravity', model: 'gemini-4-neon' };

  it('offers a signed-in local Agy model', () => {
    expect(isLocalAgyRouteOffered([agy()], route)).toBe(true);
  });

  it('skips Agy when signed out, paused, retired, on another computer or under another source', () => {
    expect(isLocalAgyRouteOffered([agy({ connected: false })], route)).toBe(false);
    expect(isLocalAgyRouteOffered([agy({ suspended: true })], route)).toBe(false);
    expect(isLocalAgyRouteOffered([agy()], { ...route, model: 'retired' })).toBe(false);
    expect(isLocalAgyRouteOffered([agy()], { ...route, agentDeviceId: 'other-mac' })).toBe(false);
    expect(isLocalAgyRouteOffered([agy({ id: 'openai' })], { ...route, providerId: 'openai' })).toBe(false);
  });
});
