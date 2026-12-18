import { describe, expect, it, vi } from 'vitest';
import { awaitAgyStoredModelDiscovery } from '../agyStoredModelReadiness';

const waited = { allowSideEffects: true, waitForDiscovery: true };

function readers(main: boolean, pool = false) {
  return {
    readMainConnection: vi.fn(async () => main),
    readAccountSourceConnection: vi.fn(async () => true),
    isPoolAlias: vi.fn(() => pool),
  };
}

describe('Agy model discovery before checking a restored local choice', () => {
  it('waits for the signed-in Agy catalog before the stored model is checked', async () => {
    const ports = readers(true);
    await awaitAgyStoredModelDiscovery(ports, 'antigravity', 'antigravity');
    expect(ports.readMainConnection).toHaveBeenCalledExactlyOnceWith(waited);
    expect(ports.readAccountSourceConnection).not.toHaveBeenCalled();
  });

  it('falls back to the added Agy accounts when the default sign-in has no models', async () => {
    const ports = readers(false);
    await awaitAgyStoredModelDiscovery(ports, 'antigravity', 'antigravity');
    expect(ports.readAccountSourceConnection).toHaveBeenCalledExactlyOnceWith('antigravity', waited);
  });

  it('waits for the chosen Agy account, and the pool when the account id is a pool alias', async () => {
    const account = readers(true);
    await awaitAgyStoredModelDiscovery(account, 'antigravity', 'antigravity-a1b2c3d4');
    expect(account.readMainConnection).not.toHaveBeenCalled();
    expect(account.readAccountSourceConnection).toHaveBeenCalledExactlyOnceWith('antigravity-a1b2c3d4', waited);

    const alias = readers(true, true);
    await awaitAgyStoredModelDiscovery(alias, 'antigravity', 'antigravity-a1b2c3d4');
    expect(alias.readMainConnection).toHaveBeenCalledOnce();
    expect(alias.readAccountSourceConnection).not.toHaveBeenCalled();
  });

  it('leaves other engines and sources untouched, and tolerates a failed discovery', async () => {
    const ports = readers(true);
    await awaitAgyStoredModelDiscovery(ports, 'codex', 'antigravity');
    await awaitAgyStoredModelDiscovery(ports, 'antigravity', 'openai');
    await awaitAgyStoredModelDiscovery(ports, 'antigravity', null);
    expect(ports.readMainConnection).not.toHaveBeenCalled();
    expect(ports.readAccountSourceConnection).not.toHaveBeenCalled();

    const failing = { ...readers(false), readMainConnection: vi.fn(async () => { throw new Error('agy offline'); }) };
    await expect(awaitAgyStoredModelDiscovery(failing, 'antigravity', 'antigravity')).resolves.toBeUndefined();
    expect(failing.readAccountSourceConnection).toHaveBeenCalledOnce();
  });
});
