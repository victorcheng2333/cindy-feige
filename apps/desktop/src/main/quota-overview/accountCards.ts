import { GROK_MARK_PATH, GROK_MARK_VIEW_BOX } from '@cindy/maker-shared/branding';
import { createQuotaAccountsStore, type QuotaAccountsLink } from '@cindy/maker-shared/quota-accounts-store';

import type { MenubarAccounts, MenubarView } from '../../shared/menubarQuota.js';
import { getAppCapabilities } from '../appCapabilities.js';
import { getActiveAppSession, ownerScopedUserDataPath } from '../appSessionState.js';
import { remoteBackgroundInvoke } from '../device-link/index.js';
import { dispatchLocalInvoke } from '../device-link/invoke-registry.js';
import { defaultDeps as deviceDirectoryDeps, handleListDevices } from '../device-link/ipc.js';
import { createLogger } from '../logger.js';
import { familyLogo } from '../menubar/logos.js';
import { isRemoteQuotaDevice } from '../menubar/remoteSubscriptions.js';
import { parseSubscriptionAccountCommand } from '../subscription-accounts/commands.js';
import { executeSubscriptionAccountCommand } from '../subscription-accounts/service.js';
import { readPluginHarnessUsage } from '../cindy-brain/pluginHarnesses.js';
import { listPluginEngineViews } from '../maker-ipc/pluginEnginesIpc.js';
import { PLUGIN_ENGINES_INVOKE } from '../../shared/pluginEngines.js';
import { SUBSCRIPTION_ACCOUNTS_CHANNEL } from '../../shared/subscriptionAccounts.js';
import { accountCardsPersistence, buildMenubarAccounts, SELF_COMPUTER } from './accountCardsCore.js';

const log = createLogger('account-cards');

const REFRESH_INTERVAL_MS = 60_000;
const WARM_UP_DELAY_MS = 20_000;
const CACHE_FILE = 'quota-accounts.json';

const GROK_LOGO_SVG =
  `<svg viewBox="${GROK_MARK_VIEW_BOX}" fill="currentColor" aria-hidden="true">`
  + `<path d="${GROK_MARK_PATH}"/>`
  + '</svg>';

const PLUGIN_LOGO_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"/><path d="M12 12 20 7.5"/><path d="M12 12v9"/><path d="M12 12 4 7.5"/>'
  + '</svg>';

const LOGOS = {
  Claude: familyLogo('claude'),
  Antigravity: familyLogo('antigravity'),
  ChatGPT: familyLogo('codex'),
  Plugin: PLUGIN_LOGO_SVG,
  Grok: GROK_LOGO_SVG,
};

async function readSelf(channel: string, args: unknown[]): Promise<unknown> {
  try {
    if (channel === SUBSCRIPTION_ACCOUNTS_CHANNEL) {
      return await executeSubscriptionAccountCommand(parseSubscriptionAccountCommand(args[0], true));
    }
    if (channel === PLUGIN_ENGINES_INVOKE.LIST) {
      return listPluginEngineViews();
    }
    if (channel === PLUGIN_ENGINES_INVOKE.USAGE) {
      const key = typeof args[0] === 'string' ? args[0] : '';
      if (!key) return null;
      const force = Boolean(args[1] && typeof args[1] === 'object' && (args[1] as { forceRefresh?: unknown }).forceRefresh === true);
      return await readPluginHarnessUsage(key, undefined, force ? { force: true } : undefined);
    }
    return await dispatchLocalInvoke(channel, args);
  } catch (error) {
    log.info('local account read failed', { channel, error: error instanceof Error ? error.message.slice(0, 200) : typeof error });
    throw error;
  }
}

export const quotaAccountsLink: QuotaAccountsLink = {
  async listComputers() {
    if (!getAppCapabilities().canUseDeviceLink) return { deviceIds: [SELF_COMPUTER], complete: true };
    try {
      const { devices } = await handleListDevices(deviceDirectoryDeps());
      return {
        deviceIds: [SELF_COMPUTER, ...devices.filter(isRemoteQuotaDevice).map((device) => device.deviceId)],
        complete: true,
      };
    } catch {
      return { deviceIds: [SELF_COMPUTER], complete: false };
    }
  },
  async invoke(deviceId, channel, args) {
    if (deviceId === SELF_COMPUTER) return readSelf(channel, args);
    const response = await remoteBackgroundInvoke(deviceId, channel, args);
    if (!response.ok) throw Object.assign(new Error(response.error.message), { code: response.error.code });
    return response.result;
  },
};

export class AccountCards {
  private readonly store = createQuotaAccountsStore(accountCardsPersistence);
  private readonly unsubscribe: () => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private startedAtMs = -Infinity;
  private claiming = false;
  private readonly warmUp: ReturnType<typeof setTimeout>;

  constructor(onChange: () => void) {
    this.unsubscribe = this.store.subscribe(() => {
      if (!this.claiming) onChange();
    });
    this.warmUp = setTimeout(() => this.refresh(false), WARM_UP_DELAY_MS);
  }

  view(details: MenubarView['details']): MenubarAccounts | undefined {
    if (!this.claimActiveOwner()) return undefined;
    return buildMenubarAccounts(this.store.read(), this.store.members(), details, LOGOS);
  }

  private claimActiveOwner(): string | null {
    const { dataOwnerId, generation } = getActiveAppSession();
    const owner = dataOwnerId ? `${dataOwnerId}:${generation}` : null;
    if (this.store.read().owner === owner) return owner;
    this.startedAtMs = -Infinity;
    this.claiming = true;
    try {
      this.store.claim(owner, owner ? ownerScopedUserDataPath(CACHE_FILE) : null);
    } finally {
      this.claiming = false;
    }
    return owner;
  }

  setOpen(open: boolean): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (!open) return;
    this.refresh(false);
    this.timer = setInterval(() => this.refresh(false), REFRESH_INTERVAL_MS);
  }

  refresh(force: boolean): void {
    const owner = this.claimActiveOwner();
    const now = Date.now();
    if (!owner || (!force && now - this.startedAtMs < REFRESH_INTERVAL_MS - 1_000)) return;
    this.startedAtMs = now;
    void this.store.refreshAll(quotaAccountsLink).then(() => {
      const { accounts, onlineComputers } = this.store.read();
      const count = (service: string) => accounts.filter((account) => account.service === service).length;
      log.info('account cards read', {
        computers: onlineComputers,
        claude: count('Claude'),
        antigravity: count('Antigravity'),
        codex: count('ChatGPT'),
        plugin: count('Plugin'),
        unread: accounts.filter((account) => account.windows.length === 0).length,
      });
    });
  }

  refreshOne(accountId: string): void {
    void this.store.refreshOne(quotaAccountsLink, accountId);
  }

  reorder(accountIds: readonly string[]): void {
    this.store.reorder(accountIds);
  }

  dispose(): void {
    clearTimeout(this.warmUp);
    this.setOpen(false);
    this.unsubscribe();
    this.store.claim(null);
  }
}
