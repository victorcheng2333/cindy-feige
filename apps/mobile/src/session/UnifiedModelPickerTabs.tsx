import { useCallback, useMemo, useState } from 'react';
import { LOCAL_PREFERENCE_MINIMAL_MODEL_PICKER } from './localModelPickerPreference';
import { pluginEngineGroupsForTab, pluginEngineTabs, selectedPluginEngineTab } from './pluginEngineTabs';
import { UnifiedModelPickerView } from './UnifiedModelPickerView';
import type { UnifiedMobilePickerViewProps } from './UnifiedModelPickerSheet';

const NO_MODEL_GROUPS: UnifiedMobilePickerViewProps['groups'] = [];
const NO_GROUPS: NonNullable<UnifiedMobilePickerViewProps['pluginEngines']>['groups'] = [];

export function UnifiedModelPickerTabs(props: UnifiedMobilePickerViewProps) {
  const groups = props.pluginEngines?.groups ?? NO_GROUPS;
  const enabled = LOCAL_PREFERENCE_MINIMAL_MODEL_PICKER && props.agents.length > 0 && !props.query;
  const tabs = useMemo(() => (enabled ? pluginEngineTabs(groups, props.agents) : []), [enabled, groups, props.agents]);
  const [picked, setPicked] = useState<{ visible: boolean; tab: string | null } | null>(null);
  if (picked && picked.visible !== props.visible) setPicked(null);
  const onlyPlugins = !props.loading && !props.groups.length && !props.otherModels && !props.modelGroups && !props.fallbackOption;
  const wanted = picked ? picked.tab : selectedPluginEngineTab(groups) ?? (onlyPlugins ? tabs[0]?.key ?? null : null);
  const active = tabs.some((tab) => tab.key === wanted) ? wanted : null;
  const shown = useMemo(() => (tabs.length ? pluginEngineGroupsForTab(groups, active) : groups), [active, groups, tabs.length]);
  const { visible, onBrowseAgent: browseAgent, pluginEngines: suppliedPluginEngines } = props;
  const pick = useCallback((tab: string | null) => setPicked({ visible, tab }), [visible]);
  const pluginEngines = useMemo(
    () => (suppliedPluginEngines ? { ...suppliedPluginEngines, groups: shown } : undefined),
    [shown, suppliedPluginEngines],
  );
  const pluginTabs = useMemo(() => ({ tabs, active, onSelect: pick }), [active, pick, tabs]);
  const onBrowseAgent = useCallback<UnifiedMobilePickerViewProps['onBrowseAgent']>(async (agent) => {
    pick(null);
    await browseAgent(agent);
  }, [browseAgent, pick]);
  if (!tabs.length) return <UnifiedModelPickerView {...props} />;
  if (active === null) {
    return <UnifiedModelPickerView {...props} pluginEngines={pluginEngines} pluginTabs={pluginTabs} onBrowseAgent={onBrowseAgent} />;
  }
  return (
    <UnifiedModelPickerView
      {...props}
      groups={NO_MODEL_GROUPS}
      otherModels={undefined}
      modelGroups={undefined}
      fallbackOption={undefined}
      subTabs={undefined}
      pluginEngines={pluginEngines}
      pluginTabs={pluginTabs}
      onBrowseAgent={onBrowseAgent}
    />
  );
}
