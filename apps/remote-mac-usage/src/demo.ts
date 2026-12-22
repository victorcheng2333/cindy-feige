import { deduplicateAccounts, type Account, type Snapshot } from './model';
export function demoSnapshot(): Snapshot {
  const now = Date.now(), reset = (hours: number) => now / 1000 + hours * 3600;
  const claude: Account = {
    id: 'anthropic', providerId: 'anthropic', poolAccountId: 'default', name: 'Claude', service: 'Claude', plan: 'Max 20×', identity: 'work@example.com', updatedAt: now, failed: false,
    windows: [
      { minutes: 300, remaining: 100, resetsAt: null },
      { minutes: 10080, remaining: 68, resetsAt: reset(51) },
      { minutes: 10080, remaining: 84, resetsAt: reset(51), label: 'Sonnet' },
    ],
  };
  const agy: Account = {
    id: 'antigravity:default', providerId: 'antigravity', poolAccountId: 'default', name: 'Antigravity', service: 'Antigravity', plan: 'AI Ultra', identity: 'victor@gmail.com', updatedAt: now, failed: false,
    windows: [
      { minutes: 300, remaining: 99, resetsAt: reset(4.4), label: 'Gemini Models' },
      { minutes: 10080, remaining: 58, resetsAt: reset(114), label: 'Gemini Models' },
      { minutes: 300, remaining: 100, resetsAt: null, label: 'Claude and GPT models' },
      { minutes: 10080, remaining: 50, resetsAt: reset(153), label: 'Claude and GPT models' },
    ],
  };
  const codex: Account = {
    id: 'openai', providerId: 'openai', poolAccountId: 'default', accountKey: 'demo-codex-personal', name: 'Codex', service: 'ChatGPT', plan: 'Pro', identity: 'personal@example.com', updatedAt: now, failed: false,
    windows: [
      { minutes: 300, remaining: 26, resetsAt: reset(3.1) },
      { minutes: 10080, remaining: 76, resetsAt: reset(141) },
    ],
  };
  const devices: Snapshot['devices'] = [
    {
      deviceId: 'demo-mbp', name: 'M5 MacBook Pro', platform: 'darwin', online: true, remoteControlEnabled: true, error: null, checkedAt: now,
      providers: [
        { id: 'anthropic', name: 'Claude', service: 'Claude', accounts: ['work@example.com · Max 20×'] },
        { id: 'antigravity', name: 'Antigravity', service: 'Antigravity', accounts: ['victor@gmail.com · AI Ultra'] },
        { id: 'openai', name: 'Codex', service: 'ChatGPT', accounts: ['personal@example.com · Pro'] },
      ],
      accounts: [claude, agy, codex],
    },
    {
      deviceId: 'demo-studio', name: '办公室 Mac Studio', platform: 'darwin', online: true, remoteControlEnabled: true,
      error: null, checkedAt: now - 60_000,
      providers: [{ id: 'anthropic', name: 'Claude', service: 'Claude', accounts: ['work@example.com · Max 20×'] }],
      accounts: [{ ...claude, updatedAt: now - 60_000 }],
    },
  ];
  return {
    signedIn: true, busy: false, error: null, demo: true, login: { kind: 'idle' }, updatedAt: now,
    selectedDeviceIds: [], deviceOrder: [], disabledProviders: [],
    refreshingAccountIds: [],
    accounts: deduplicateAccounts(devices, now),
    devices,
  };
}
