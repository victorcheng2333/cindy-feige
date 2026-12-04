import { normalizeMoneyDisplay } from '@cindy/maker-shared/money-display';
import { ipcMain } from 'electron';

import { MENUBAR_GET_STATE_CHANNEL, MENUBAR_SET_ENABLED_CHANNEL, MENUBAR_SET_MONEY_DISPLAY_CHANNEL } from '../../shared/menubarQuota.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { requireBoolean } from '../utils/ipcValidate.js';
import { getMenubarState, setMenubarEnabled, setMenubarMoneyDisplay } from './service.js';
import type { WindowsQuotaPanel } from '../quota-overview/windowsPanel.js';

/** Settings → Window behavior toggle. Local app renderer only; not a device-link capability. */
export function registerMenubarIpc(
  getTrayPanel: () => WindowsQuotaPanel | null | Promise<WindowsQuotaPanel | null>,
): void {
  ipcMain.handle(MENUBAR_SET_MONEY_DISPLAY_CHANNEL, (event, value: unknown) => {
    assertTrustedAppRendererEvent(event);
    setMenubarMoneyDisplay(normalizeMoneyDisplay(value));
    return { ok: true };
  });
  ipcMain.handle(MENUBAR_GET_STATE_CHANNEL, async (event) => {
    assertTrustedAppRendererEvent(event);
    return (await getTrayPanel())?.state ?? getMenubarState();
  });
  ipcMain.handle(MENUBAR_SET_ENABLED_CHANNEL, async (event, enabled: unknown) => {
    assertTrustedAppRendererEvent(event);
    const value = requireBoolean(enabled, 'enabled');
    return (await getTrayPanel())?.setEnabled(value) ?? setMenubarEnabled(value);
  });
}
