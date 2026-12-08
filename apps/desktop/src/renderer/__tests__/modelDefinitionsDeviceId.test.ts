import { describe, expect, it, vi } from 'vitest';
import * as capsMod from '@/hooks/useAgentCapabilities';
import * as md from '@/lib/modelDefinitions';


function model(id: string, ctx: number) {
  return { id, displayName: id, contextWindow: ctx, efforts: ['high'], defaultEffort: 'high', supportsFastMode: false };
}

function stubElectron() {
  const getCapabilities = vi.fn(async (k: string) => ({
    availableModels:
      k === 'antigravity'
        ? [model('agy-shared', 500)]
        : k === 'claude-code'
          ? [model('m', 100)]
          : [],
    hasFastMode: false,
    effortLevels: [],
    permissionModes: [],
  }));
  const invoke = vi.fn(async (_deviceId: string, _channel: string, args: unknown[]) => ({
    availableModels:
      args[0] === 'antigravity'
        ? [model('agy-shared', 950), model('agy-host-only', 1000)]
        : args[0] === 'claude-code'
          ? [model('m', 200), model('host-only', 300)]
          : [],
    hasFastMode: false,
    effortLevels: [],
    permissionModes: [],
  }));
  vi.stubGlobal('window', { electronAPI: { maker: { getCapabilities }, deviceLink: { invoke } } });
}

describe('modelDefinitions deviceId threading', () => {
  it('getModelById:本地 vs 被控端读各自缓存;被控端独有模型仅带 deviceId 时可解', async () => {
    stubElectron();
    await capsMod.preloadAllCapabilities();
    await capsMod.prefetchDeviceCapabilities('dev-1');

    expect(md.getModelById('m')?.contextWindow).toBe(100);
    expect(md.getModelById('m', 'dev-1')?.contextWindow).toBe(200);

    expect(md.getModelById('host-only')).toBeUndefined();
    expect(md.getModelById('host-only', 'dev-1')?.id).toBe('host-only');
  });

  it('getModelsForVendor / getEffortsForModel 同样按 deviceId 取', async () => {
    stubElectron();
    await capsMod.preloadAllCapabilities();
    await capsMod.prefetchDeviceCapabilities('dev-1');

    expect(md.getModelsForVendor('cc').map((m) => m.id)).toEqual(['m']);
    expect(md.getModelsForVendor('cc', 'dev-1').map((m) => m.id)).toEqual(['m', 'host-only']);
    expect(md.getEffortsForModel('host-only', 'dev-1')).toEqual(['high']);
    expect(md.getEffortsForModel('host-only')).toEqual([]);
  });
});

it('resolves Antigravity metadata from the controlled computer', async () => {
  stubElectron();
  await capsMod.preloadAllCapabilities();
  await capsMod.prefetchDeviceCapabilities('dev-1');
  expect(md.getModelsForVendor('antigravity', 'dev-1').map(m => m.id))
    .toEqual(['agy-shared', 'agy-host-only']);
  expect(md.getModelById('agy-shared', 'dev-1')?.contextWindow).toBe(950);
  expect(md.getModelById('agy-shared')?.contextWindow).toBe(500);
  expect(md.getEffortsForModel('agy-host-only', 'dev-1')).toEqual(['high']);
  expect(md.getModelById('agy-host-only')).toBeUndefined();
});
