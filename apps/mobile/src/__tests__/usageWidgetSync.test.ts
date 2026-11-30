import { describe, expect, it, vi } from 'vitest';
import type { DeviceView } from '@cindy/device-link';
import { DEVICE_LINK_USAGE_WIDGET_SNAPSHOT_CHANNEL } from '@cindy/maker-shared/device-link-contract';

const native = vi.hoisted(() => ({ readSnapshot: () => null, readPinnedDeviceIds: () => ['b'], writeSnapshot: vi.fn((_json: string) => true) }));
const storage = vi.hoisted(() => ({ getItem: vi.fn(async () => null as string | null), setItem: vi.fn(async () => undefined), removeItem: vi.fn(async () => undefined) }));
vi.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => native }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: storage }));

const { refreshUsageWidgetStore, refreshUsageWidgets } = await import('@/widgets/usageWidgetSync');

function device(deviceId: string, patch: Partial<DeviceView> = {}): DeviceView {
  return {
    deviceId, name: deviceId, platform: 'darwin', appVersion: '1', lastSeenAt: null,
    online: true, busy: false, remoteControlEnabled: true, isSelf: false, ...patch,
  };
}

const snapshot = { version: 1, sources: [], usage: { scope: 'all', days: [], daily: [] }, strings: {} };
const tooOld = Object.assign(new Error('[CHANNEL_NOT_ALLOWED] not allowed'), { code: 'CHANNEL_NOT_ALLOWED' });

// A computer that does not answer keeps its last state; "automatic" sticks to the computer
// that answered last; only "every reachable computer is too old" shows the update prompt.
describe('refreshUsageWidgetStore', () => {
  it('asks Macs first, skips this phone and remote-off devices, and lists offline computers', async () => {
    const asked: string[] = [];
    const invoke = vi.fn(async (deviceId: string, channel: string) => {
      asked.push(deviceId);
      expect(channel).toBe(DEVICE_LINK_USAGE_WIDGET_SNAPSHOT_CHANNEL);
      return { ok: true, snapshot };
    });
    const store = await refreshUsageWidgetStore(null, [
      device('pc', { platform: 'win32' }),
      device('phone', { platform: 'ios', isSelf: true }),
      device('off', { online: false }),
      device('locked', { remoteControlEnabled: false }),
      device('mac'),
    ], invoke as never, [], () => 7);
    expect(asked).toEqual(['mac']);
    expect(store.autoDeviceId).toBe('mac');
    expect(store.computers.map(computer => computer.id)).toEqual(['pc', 'off', 'mac']);
    expect(store.states.mac).toMatchObject({ kind: 'snapshot', deviceName: 'mac', receivedAtMs: 7 });
  });

  it('prefers the computer that answered last, asks pinned ones too, and keeps what went unanswered', async () => {
    const first = await refreshUsageWidgetStore(null, [device('mac'), device('pc', { platform: 'win32' })],
      (async () => ({ ok: true, snapshot })) as never, ['pc'], () => 1);
    const previous = { ...first, autoDeviceId: 'pc' };
    const asked: string[] = [];
    const invoke = vi.fn(async (deviceId: string) => {
      asked.push(deviceId);
      if (deviceId === 'pc') throw new Error('timeout');
      return { ok: true, snapshot };
    });
    const store = await refreshUsageWidgetStore(previous, [device('mac'), device('pc', { platform: 'win32' }), device('mini')],
      invoke as never, ['mini'], () => 2);
    expect(asked).toEqual(['pc', 'mac', 'mini']);
    expect(store.autoDeviceId).toBe('mac');
    expect(store.states.pc).toMatchObject({ kind: 'snapshot', receivedAtMs: 1 });
    expect(store.states.mini).toMatchObject({ kind: 'snapshot', receivedAtMs: 2 });
  });

  it('prompts for an update only when every reachable computer lacks the channel', async () => {
    const allOld = await refreshUsageWidgetStore(null, [device('a'), device('b')], (async () => { throw tooOld; }) as never, [], () => 1);
    expect(allOld.autoDeviceId).toBe('a');
    expect(allOld.states.a).toEqual({ kind: 'update-desktop', receivedAtMs: 1 });

    const mixed = vi.fn()
      .mockRejectedValueOnce(tooOld)
      .mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    expect((await refreshUsageWidgetStore(null, [device('a'), device('b')], mixed as never)).autoDeviceId).toBeNull();
  });

  it('keeps a downgraded computer\'s snapshot unless a widget is set to it', async () => {
    const kept = { kind: 'snapshot' as const, receivedAtMs: 5, deviceName: 'a', snapshot: snapshot as never };
    const previous = { version: 2 as const, autoDeviceId: 'a', computers: [], states: { a: kept } };
    const answer = () => vi.fn().mockRejectedValueOnce(tooOld).mockResolvedValueOnce({ ok: false, reason: 'unavailable' });
    const auto = await refreshUsageWidgetStore(previous, [device('a'), device('b')], answer() as never, [], () => 9);
    expect(auto.autoDeviceId).toBe('a');
    expect(auto.states.a).toBe(kept);
    const pinned = await refreshUsageWidgetStore(previous, [device('a'), device('b')], answer() as never, ['a'], () => 9);
    expect(pinned.states.a).toEqual({ kind: 'update-desktop', receivedAtMs: 9 });
  });

  // Regression (2026-11-22 phone log): right after the phone reconnects, the roster briefly
  // shows the computer as offline and not controllable. That refresh used to drop the kept
  // reading and the automatic choice, so the drawer said there was no quota until the next
  // answer. Minimum input: kept reading for 'mac', roster row { online: false,
  // remoteControlEnabled: false }. Tier: unit, in-process fake invoke.
  it('keeps the reading of a computer that is briefly unreachable, drops one that left the account', async () => {
    const kept = { kind: 'snapshot' as const, receivedAtMs: 5, deviceName: 'mac', snapshot: snapshot as never };
    const previous = { version: 2 as const, autoDeviceId: 'mac', computers: [{ id: 'mac', name: 'mac' }],
      states: { mac: kept, gone: kept } };
    const invoke = vi.fn();
    const store = await refreshUsageWidgetStore(previous,
      [device('mac', { online: false, remoteControlEnabled: false })], invoke as never, [], () => 9);
    expect(invoke).not.toHaveBeenCalled();
    expect(store.autoDeviceId).toBe('mac');
    expect(store.states).toEqual({ mac: kept });
  });
});

// Production refreshUsageWidgets: late reads cannot write or issue another peer request
// after timeout/account change/new refresh (#11178). Prior coverage only tested peer selection.
// Minimum input: suspend the list, first or last peer; invalidate, resume. Tier: unit; no real waits.
// Measured wall time for this file: 1.31 s.
it.each(['list', 'peer', 'last-peer'] as const)('discards an expired refresh waiting on %s', async (stage) => {
  native.writeSnapshot.mockClear();
  let resume!: () => void;
  const suspended = new Promise<void>((resolve) => { resume = resolve; });
  let active = true;
  const invoke = vi.fn(async () => { if (stage !== 'list') await suspended; return { ok: true, snapshot }; });
  const latest = { current: {
    readDeviceList: async () => { if (stage === 'list') await suspended; return { devices: stage === 'last-peer' ? [device('a')] : [device('a'), device('b')] }; },
    invoke: invoke as never, accountGeneration: 1, userId: 'account',
  } };
  const pending = refreshUsageWidgets(latest, 1, () => active).catch(() => false);
  await Promise.resolve();
  active = false;
  resume();
  expect(await pending).toBe(false);
  expect(invoke).toHaveBeenCalledTimes(stage === 'list' ? 0 : 1);
  expect(native.writeSnapshot).not.toHaveBeenCalled();
});

// Both mobile surfaces subscribe to the widget's automatic selection. A pinned
// computer finishing later must not replace it or expose another account's data.
it('publishes the automatic reading to the active account only', async () => {
  const { automaticUsageState, readUsageWidgetStore, subscribeUsageWidgetStore, writeUsageWidgetStore } = await import('@/widgets/usageWidgetSync');
  const store = await refreshUsageWidgetStore(null, [device('a'), device('b')],
    (async () => ({ ok: true, snapshot })) as never, ['b']);
  const notify = vi.fn();
  const unsubscribe = subscribeUsageWidgetStore(notify);
  writeUsageWidgetStore({ ...store, accountId: 'owner' });
  expect(notify).toHaveBeenCalledOnce();
  expect(automaticUsageState(readUsageWidgetStore(), 'owner')).toBe(store.states.a);
  expect(automaticUsageState(readUsageWidgetStore(), 'other')).toBeNull();
  expect(automaticUsageState(readUsageWidgetStore())).toBeNull();
  unsubscribe();
});

// Regression: mobile moneyDisplay (USD/CNY/rate) must project the widget App Group payload
// without double-converting across rate edits or reverting to original, and pinned widget links
// must resolve the pinned computer's state when available. Minimal input: CNY snapshot with
// daily spend + balance; tier: unit via production writeUsageWidgetStore / reapply / usageStateForDevice.
it('projects widget snapshots into the selected display currency losslessly and resolves pinned devices', async () => {
  const {
    readUsageWidgetStore,
    reapplyUsageWidgetMoneyDisplay,
    usageStateForDevice,
    writeUsageWidgetStore,
  } = await import('@/widgets/usageWidgetSync');
  const cnySnapshot = {
    version: 1 as const,
    generatedAtMs: 1,
    updatedAtMs: 1,
    locale: 'zh-CN',
    moneySymbol: '¥',
    sources: [
      {
        id: 'cindy-balance', kind: 'balance' as const, name: '余额', logo: 'cindy' as const, monogram: 'C',
        value: '¥67.00', unit: null, label: null, level: 'normal' as const, fill: 0.5, reserve: false,
        emphasized: false, when: '', resetsAtMs: null,
        detail: { title: 'Cindy', plan: '', rings: [], bigValue: '¥67.00', bigUnit: null, bigColor: null, bigCompact: true, bigCaption: '', legend: [] },
      },
    ],
    usage: {
      scope: 'all' as const,
      days: ['2026-11-30'],
      daily: [{ money: [67, 13.4, 0] as [number, number, number], paid: 6.7, acpEstimate: 6.7, models: [67, 13.4], tokens: [1000, 500, 0] as [number, number, number] }],
    },
    strings: {},
  };
  native.writeSnapshot.mockClear();
  writeUsageWidgetStore({
    version: 2,
    accountId: 'owner',
    autoDeviceId: 'a',
    computers: [{ id: 'a', name: 'Mac A' }, { id: 'b', name: 'Mac B' }],
    states: {
      a: { kind: 'snapshot', receivedAtMs: 1, deviceName: 'Mac A', snapshot: cnySnapshot },
      b: { kind: 'snapshot', receivedAtMs: 2, deviceName: 'Mac B', snapshot: { ...cnySnapshot, moneySymbol: '$' } },
      c: { kind: 'snapshot', receivedAtMs: 3, deviceName: 'Mac C', snapshot: { ...cnySnapshot, moneySymbol: '≈ ¥' } },
    },
  }, { currency: 'USD', usdToCny: 6.7 });

  const writtenUsd = JSON.parse(native.writeSnapshot.mock.calls[0]![0] as string);
  expect(writtenUsd.states.a.snapshot.moneySymbol).toBe('≈ $');
  expect(writtenUsd.states.a.snapshot.usage.daily[0].money[0]).toBeCloseTo(10, 5);
  expect(writtenUsd.states.a.snapshot.usage.daily[0].paid).toBeCloseTo(1, 5);
  expect(writtenUsd.states.a.snapshot.usage.daily[0].acpEstimate).toBeCloseTo(1, 5);
  expect(writtenUsd.states.a.snapshot.sources[0].value).toBe('≈ $10.00');
  expect(writtenUsd.states.a.snapshot.sources[0].detail.bigValue).toBe('≈ $10.00');
  // Already-USD computer stays `$` without conversion prefix.
  expect(writtenUsd.states.b.snapshot.moneySymbol).toBe('$');
  // Mixed-currency CN desktop snapshot (`≈ ¥`) must also convert to USD.
  expect(writtenUsd.states.c.snapshot.moneySymbol).toBe('≈ $');
  expect(writtenUsd.states.c.snapshot.usage.daily[0].money[0]).toBeCloseTo(10, 5);

  // Changing rate re-projects from rawStates (no double conversion).
  native.writeSnapshot.mockClear();
  expect(reapplyUsageWidgetMoneyDisplay('owner', { currency: 'USD', usdToCny: 10 })).toBe(true);
  const writtenNewRate = JSON.parse(native.writeSnapshot.mock.calls[0]![0] as string);
  expect(writtenNewRate.states.a.snapshot.usage.daily[0].money[0]).toBeCloseTo(6.7, 5);
  expect(writtenNewRate.states.a.snapshot.sources[0].value).toBe('≈ $6.70');

  // Same preference is a no-op (does not trigger an extra WidgetKit reload).
  native.writeSnapshot.mockClear();
  expect(reapplyUsageWidgetMoneyDisplay('owner', { currency: 'USD', usdToCny: 10 })).toBe(false);
  expect(native.writeSnapshot).not.toHaveBeenCalled();

  // Switching back to original restores raw CNY values cleanly.
  expect(reapplyUsageWidgetMoneyDisplay('owner', { currency: 'original', usdToCny: 10 })).toBe(true);
  const writtenOrig = JSON.parse(native.writeSnapshot.mock.calls[0]![0] as string);
  expect(writtenOrig.states.a.snapshot.moneySymbol).toBe('¥');
  expect(writtenOrig.states.a.snapshot.sources[0].value).toBe('¥67.00');

  // Pinned device resolves that device's raw state and falls back to automatic when unknown.
  expect(usageStateForDevice(readUsageWidgetStore(), 'owner', 'b')).toMatchObject({ deviceName: 'Mac B' });
  expect(usageStateForDevice(readUsageWidgetStore(), 'owner', 'missing')).toMatchObject({ deviceName: 'Mac A' });
  expect(usageStateForDevice(readUsageWidgetStore(), 'other', 'b')).toBeNull();
});

// Regression: if AsyncStorage fails transiently (unhydrated), refreshUsageWidgets must preserve
// the previously persisted display currency instead of reverting the App Group widget to original.
// Minimal input: persisted USD store + failing AsyncStorage.getItem; tier: unit via refreshUsageWidgets.
it('preserves persisted display currency when preference storage read fails', async () => {
  // reset-modules: simulate cold process restart before AsyncStorage hydration
  vi.resetModules();
  storage.getItem.mockRejectedValueOnce(new Error('storage unavailable'));
  const { isMoneyDisplayPreferencesHydrated } = await import('@/settings/moneyDisplayPreferences');
  const { refreshUsageWidgets, writeUsageWidgetStore } = await import('@/widgets/usageWidgetSync');
  const cnySnapshot = {
    version: 1 as const,
    generatedAtMs: 1,
    updatedAtMs: 1,
    locale: 'zh-CN',
    moneySymbol: '≈ ¥',
    sources: [],
    usage: { scope: 'all' as const, days: ['2026-11-30'], daily: [{ money: [67, 0, 0] as [number, number, number], paid: 6.7, tokens: [100, 0, 0] as [number, number, number] }] },
    strings: {},
  };
  writeUsageWidgetStore({
    version: 2,
    accountId: 'owner',
    autoDeviceId: 'a',
    computers: [{ id: 'a', name: 'Mac A' }],
    states: { a: { kind: 'snapshot', receivedAtMs: 1, deviceName: 'Mac A', snapshot: cnySnapshot } },
  }, { currency: 'USD', usdToCny: 6.7 });
  native.writeSnapshot.mockClear();
  const latest = { current: {
    readDeviceList: async () => ({ devices: [device('a')] }),
    invoke: (async () => ({ ok: true, snapshot: cnySnapshot })) as never,
    accountGeneration: 1,
    userId: 'owner',
  } };
  expect(isMoneyDisplayPreferencesHydrated()).toBe(false);
  expect(await refreshUsageWidgets(latest, 1, () => true)).toBe(true);
  expect(isMoneyDisplayPreferencesHydrated()).toBe(false);
  const written = JSON.parse(native.writeSnapshot.mock.calls[0]![0] as string);
  expect(written.states.a.snapshot.moneySymbol).toBe('≈ $');
  expect(written.states.a.snapshot.usage.daily[0].money[0]).toBeCloseTo(10, 5);
});
