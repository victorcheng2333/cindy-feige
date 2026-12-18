import { isAgyAccountProviderId, isBuiltinAgyProviderId } from '@cindy/maker-shared';

type DiscoveryOptions = { allowSideEffects: true; waitForDiscovery: true };

export interface AgyStoredModelReaders {
  readMainConnection: (options: DiscoveryOptions) => Promise<boolean>;
  readAccountSourceConnection: (providerId: string, options: DiscoveryOptions) => Promise<boolean>;
  isPoolAlias: (providerId: string) => boolean;
}

export async function awaitAgyStoredModelDiscovery(
  readers: AgyStoredModelReaders,
  agent: string,
  providerId: string | null | undefined,
): Promise<void> {
  if (agent !== 'antigravity' || !isBuiltinAgyProviderId(providerId)) return;
  const options: DiscoveryOptions = { allowSideEffects: true, waitForDiscovery: true };
  const safely = (read: Promise<boolean>) => read.catch(() => false);
  if (!isAgyAccountProviderId(providerId) || readers.isPoolAlias(providerId)) {
    if (await safely(readers.readMainConnection(options))) return;
  }
  await safely(readers.readAccountSourceConnection(providerId, options));
}
