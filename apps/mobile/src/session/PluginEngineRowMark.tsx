import { useTheme } from '@/theme';
import { MobileModelIconMark } from './MobileProviderMark';
import { PluginEngineMark } from './PluginEngineMark';
import { pluginEngineRowBrand } from './pluginEngineBrand';
import type { UnifiedMobilePluginEngineRow } from './pluginEngines';

export function PluginEngineRowMark({ row, size }: { row: UnifiedMobilePluginEngineRow; size: number }) {
  const { colors } = useTheme();
  const brand = pluginEngineRowBrand(row);
  const remote = row.remoteDevice != null;
  return brand === 'claude' || brand === 'openai' ? (
    <MobileModelIconMark icon={brand} name={row.title} color={colors.textSecondary} remote={remote} routed={row.routed} />
  ) : (
    <PluginEngineMark brand={brand} iconDataUrl={row.iconDataUrl} remote={remote} routed={row.routed} size={size} />
  );
}
