import { describe, expect, it } from 'vitest';
import { parseSubscriptionAccountCommand } from '../commands.js';

describe('parseSubscriptionAccountCommand', () => {
  it.each(['anthropic', 'openai'] as const)('accepts moving the built-in default %s account to its own provider', providerId => {
    expect(parseSubscriptionAccountCommand({ action: 'place', providerId, accountId: 'default', target: null })).toEqual({
      action: 'place', providerId, accountId: 'default', target: null,
    });
  });

  it.each(['anthropic', 'openai', 'antigravity', 'anthropic-12345678'] as const)(
    'accepts refreshUsageAccountId when usage refresh is allowed for %s and rejects otherwise',
    providerId => {
      const request = { action: 'read', providerId, refreshUsageAccountId: 'default' };
      expect(() => parseSubscriptionAccountCommand(request, false)).toThrow();
      expect(parseSubscriptionAccountCommand(request, false, true)).toEqual(request);
      expect(parseSubscriptionAccountCommand(request, true)).toEqual(request);
    },
  );
});
