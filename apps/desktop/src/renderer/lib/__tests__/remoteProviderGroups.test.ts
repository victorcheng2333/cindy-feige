import type { ProviderView } from '@cindy/model-providers';
import { describe, expect, it } from 'vitest';

import {
  collectRemoteProviderGroups,
  providerGroupMemberOfRoute,
  remoteProviderEntryKey,
} from '../remoteProviderGroups';
import type { ProviderGroupConfig } from '../../../shared/providerGroup';

function provider(id: string, extra: Record<string, unknown> = {}): ProviderView {
  return { id, name: id, agents: ['claude-code'], connected: true, remoteInvocationEnabled: true, models: {}, routing: {}, ...extra } as unknown as ProviderView;
}

function group(members: Array<Record<string, unknown>>) {
  return { strategy: 'expiring', autoSwitch: true, members: [{ kind: 'local' }, ...members] };
}

describe('collectRemoteProviderGroups', () => {
  it('records another computer’s group and keeps every member listed on its own', () => {
    const result = collectRemoteProviderGroups([
      {
        deviceId: 'mini',
        providers: [provider('anthropic', {
          group: group([
            { kind: 'device', agentDeviceId: 'studio', providerId: 'anthropic-1a2b3c4d' },
            { kind: 'share', agentDeviceId: 'share:s1', providerId: 'anthropic' },
          ]),
        })],
      },
      { deviceId: 'studio', providers: [provider('anthropic-1a2b3c4d'), provider('openai')] },
    ]);
    expect(result.groups.get(remoteProviderEntryKey('mini', 'anthropic'))?.members).toHaveLength(3);
    expect(result.hidden.size).toBe(0);
    expect(result.memberOf.size).toBe(0);
  });

  it('keeps both groups when two groups contain each other', () => {
    const result = collectRemoteProviderGroups([
      { deviceId: 'mini', providers: [provider('anthropic', { group: group([{ kind: 'device', agentDeviceId: 'studio', providerId: 'anthropic' }]) })] },
      { deviceId: 'studio', providers: [provider('anthropic', { group: group([{ kind: 'device', agentDeviceId: 'mini', providerId: 'anthropic' }, { kind: 'device', agentDeviceId: 'laptop', providerId: 'anthropic' }]) })] },
    ]);
    expect(result.groups.size).toBe(2);
    expect(result.hidden.size).toBe(0);
  });

  it('keeps the remote members of groups this computer created listed on their own', () => {
    const local = {
      strategy: 'expiring' as const,
      autoSwitch: true,
      members: [
        { key: 'local', kind: 'local' as const, agentDeviceId: null, providerId: 'anthropic', limit: 4, weight: 1, paused: false },
        { key: 'device:studio:anthropic', kind: 'device' as const, agentDeviceId: 'studio', providerId: 'anthropic', limit: 4, weight: 1, paused: false },
      ],
    };
    const result = collectRemoteProviderGroups([{ deviceId: 'studio', providers: [provider('anthropic')] }], { anthropic: local });
    expect(result.hidden.size).toBe(0);
    expect(result.memberOf.size).toBe(0);
    expect(result.groups.size).toBe(0);
  });

  it('ignores groups on providers not open for remote use and malformed summaries', () => {
    const result = collectRemoteProviderGroups([
      { deviceId: 'mini', providers: [
        provider('anthropic', { remoteInvocationEnabled: false, group: group([{ kind: 'device', agentDeviceId: 'studio', providerId: 'a' }]) }),
        provider('openai', { group: { members: 'nope' } }),
      ] },
    ]);
    expect(result.hidden.size).toBe(0);
    expect(result.groups.size).toBe(0);
  });

  it('can retain a closed group for settings management without changing the default remote list', () => {
    const result = collectRemoteProviderGroups([
      { deviceId: 'mini', providers: [
        provider('anthropic', { remoteInvocationEnabled: false, group: group([{ kind: 'device', agentDeviceId: 'studio', providerId: 'anthropic' }]) }),
      ] },
    ], {}, { includeDisabledGroups: true });
    expect(result.groups.has(remoteProviderEntryKey('mini', 'anthropic'))).toBe(true);
    expect(result.hidden.size).toBe(0);
  });
});

describe('providerGroupMemberOfRoute', () => {
  const member = (kind: 'local' | 'device' | 'share', agentDeviceId: string | null, providerId: string) => ({
    key: `${kind}:${agentDeviceId}:${providerId}`, kind, agentDeviceId, providerId, limit: 4, weight: 1, paused: false,
  });
  const config: ProviderGroupConfig = {
    strategy: 'expiring',
    autoSwitch: true,
    members: [
      member('local', null, 'anthropic'),
      member('device', 'studio', 'anthropic-1a2b3c4d'),
      member('device', 'desk', 'anthropic-9z'),
      member('share', 'share:s1', 'anthropic'),
    ],
  };

  it('finds the computer the task now runs on, seen from the task computer', () => {
    const of = (agentDeviceId: string | null, providerId: string) =>
      providerGroupMemberOfRoute(config, 'mini', { agentDeviceId, providerId }, 'desk');
    expect(of('mini', 'anthropic')).toEqual({ agentDeviceId: 'mini', providerId: 'anthropic' });
    expect(of('studio', 'anthropic-1a2b3c4d')).toEqual({ agentDeviceId: 'studio', providerId: 'anthropic-1a2b3c4d' });
    expect(of('share:s1', 'anthropic')).toEqual({ agentDeviceId: 'share:s1', providerId: 'anthropic' });
    expect(of(null, 'anthropic-9z')).toEqual({ agentDeviceId: null, providerId: 'anthropic-9z' });
    expect(of('desk', 'anthropic-9z')).toEqual({ agentDeviceId: null, providerId: 'anthropic-9z' });
  });

  it('does not match another provider on a member computer or a computer outside the group', () => {
    expect(providerGroupMemberOfRoute(config, 'mini', { agentDeviceId: 'studio', providerId: 'openai' }, 'desk')).toBeUndefined();
    expect(providerGroupMemberOfRoute(config, 'mini', { agentDeviceId: 'laptop', providerId: 'anthropic' }, 'desk')).toBeUndefined();
    expect(providerGroupMemberOfRoute(config, 'mini', { agentDeviceId: null, providerId: 'anthropic' }, 'desk')).toBeUndefined();
  });

  it('treats the group computer itself as the task computer for a group built here', () => {
    expect(providerGroupMemberOfRoute(config, null, { agentDeviceId: null, providerId: 'anthropic' }, 'mini'))
      .toEqual({ agentDeviceId: null, providerId: 'anthropic' });
  });
});
