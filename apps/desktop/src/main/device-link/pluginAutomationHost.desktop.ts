import { getClientEndpoint } from '../clientEndpointsService.js';
import { getDeviceId } from '../authManager.js';
import { serverApiFetch } from '../serverApiClient.desktop.js';
import { createOfficialDeviceLinkApiFetch } from './deviceLinkApi.js';
import { createPluginAutomationAccounts } from './pluginAutomationHostCore.js';

const officialDeviceLinkApiFetch = createOfficialDeviceLinkApiFetch({
  getClientEndpoint: (...args) => getClientEndpoint(...args),
  serverApiFetch: (...args) => serverApiFetch(...args),
});
export type { AutomationHostChoice } from './pluginAutomationHostCore.js';

export const pluginAutomationAccount = createPluginAutomationAccounts({
  fetch: officialDeviceLinkApiFetch,
  deviceId: () => getDeviceId(),
});
