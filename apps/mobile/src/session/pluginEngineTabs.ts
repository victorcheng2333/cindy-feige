import { isAntigravityEngine } from '@cindy/maker-shared/branding';
import { mobileAgentLabel } from './sessionAgentSwitch';
import { isMobileSourceRouteProviderId } from './sourceRouteProviders';
import type { UnifiedMobilePluginEngineGroup } from './pluginEngines';

export interface PluginEngineTab {
  key: string;
  label: string;
}

function pluginEngineTabKey(providerId: string): string {
  return providerId.replace(/^acp-plugin:/, '').split('@')[0]!.replace(/^_ns__(?:local__)?/, '').toLowerCase();
}

export function pluginEngineTabs(
  groups: readonly UnifiedMobilePluginEngineGroup[],
  agents: readonly string[] = [],
): PluginEngineTab[] {
  const tabs = new Map<string, PluginEngineTab>();
  for (const group of groups) {
    if (isMobileSourceRouteProviderId(group.providerId)) continue;
    const key = pluginEngineTabKey(group.providerId);
    const name = group.rows.find((row) => row.engineName)?.engineName ?? group.title;
    const label = !agents.includes('antigravity') && isAntigravityEngine({ providerId: group.providerId, name })
      ? mobileAgentLabel('antigravity')
      : name;
    const known = tabs.get(key);
    if (!known) tabs.set(key, { key, label });
    else if (!group.deviceId) known.label = label;
  }
  return [...tabs.values()];
}

export function selectedPluginEngineTab(groups: readonly UnifiedMobilePluginEngineGroup[]): string | null {
  const group = groups.find((item) => !isMobileSourceRouteProviderId(item.providerId) && item.rows.some((row) => row.selected));
  return group ? pluginEngineTabKey(group.providerId) : null;
}

export function pluginEngineGroupsForTab(
  groups: readonly UnifiedMobilePluginEngineGroup[],
  tab: string | null,
): UnifiedMobilePluginEngineGroup[] {
  if (tab === null) return groups.filter((group) => isMobileSourceRouteProviderId(group.providerId));
  return groups
    .filter((group) => !isMobileSourceRouteProviderId(group.providerId) && pluginEngineTabKey(group.providerId) === tab)
    .map((group) => ({
      ...group,
      rows: group.rows.map(({ subtitle: _subtitle, quotaLabel, ...row }) => ({
        ...row,
        ...(quotaLabel && !group.quota ? { quotaLabel } : {}),
      })),
    }));
}
