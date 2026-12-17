import { describe, expect, it } from 'vitest';

import { agentActivityPackagingBlocker } from '../native/agent-island/live-activity/build.mjs';

const base = { platform: 'darwin', arch: 'arm64', env: {}, hostVersion: '27.3', sdkVersion: '27.3' };

describe('agentActivityPackagingBlocker', () => {
  it('blocks Apple silicon packaging on macOS 27.3 when Xcode only has an older SDK', () => {
    const blocker = agentActivityPackagingBlocker({ ...base, sdkVersion: '27.0' });
    expect(blocker).toContain('macOS SDK 27.0');
    expect(blocker).toContain('CINDY_LIVE_ACTIVITY=0');
  });

  it('blocks universal packaging and an undetectable SDK the same way', () => {
    expect(agentActivityPackagingBlocker({ ...base, arch: 'universal', sdkVersion: '27.1' })).not.toBeNull();
    expect(agentActivityPackagingBlocker({ ...base, sdkVersion: '' })).toContain('SDK unknown');
  });

  it('allows packaging once the SDK reaches 27.3 or newer', () => {
    expect(agentActivityPackagingBlocker(base)).toBeNull();
    expect(agentActivityPackagingBlocker({ ...base, sdkVersion: '27.4' })).toBeNull();
    expect(agentActivityPackagingBlocker({ ...base, hostVersion: '28.0', sdkVersion: '28.0' })).toBeNull();
  });

  it('keeps older build hosts, Intel builds and other platforms on the silent skip path', () => {
    expect(agentActivityPackagingBlocker({ ...base, hostVersion: '27.2', sdkVersion: '27.0' })).toBeNull();
    expect(agentActivityPackagingBlocker({ ...base, hostVersion: '26.4', sdkVersion: '26.2' })).toBeNull();
    expect(agentActivityPackagingBlocker({ ...base, arch: 'x64', sdkVersion: '27.0' })).toBeNull();
    expect(agentActivityPackagingBlocker({ ...base, platform: 'win32', sdkVersion: '' })).toBeNull();
  });

  it('lets a deliberate CINDY_LIVE_ACTIVITY=0 package proceed', () => {
    expect(agentActivityPackagingBlocker({ ...base, env: { CINDY_LIVE_ACTIVITY: '0' }, sdkVersion: '27.0' })).toBeNull();
  });
});
