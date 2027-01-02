import { GROK_MARK_PATH, GROK_MARK_VIEW_BOX } from '@cindy/maker-shared/branding';
import { PluginEngineIcon } from '@/components/icons/PluginEngineIcon';
import { SegmentedControl } from '@/components/ui/segmented-control';
import type { MakerVendor } from '@/lib/ccAgent.types';

import { AGENT_OPTIONS } from './agentOptions';

export interface VendorSwitcherExtraOption {
  value: string;
  label: string;
  iconDataUrl?: string;
}

export function GrokMonochromeMark({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox={GROK_MARK_VIEW_BOX}
      fill="currentColor"
      aria-hidden="true"
      className={className ? `shrink-0 ${className}` : 'shrink-0'}
    >
      <path d={GROK_MARK_PATH} />
    </svg>
  );
}

export function isGrokPluginOption(option: { value?: string; label?: string; providerId?: string; name?: string }): boolean {
  const hay = `${option.value ?? ''} ${option.label ?? ''} ${option.providerId ?? ''} ${option.name ?? ''}`.toLowerCase();
  return hay.includes('grok');
}

export function VendorSegmentedSwitcher({
  value,
  onChange,
  extraOptions,
  activeExtra = null,
  onExtraSelect,
  disabled,
  hiddenVendors = [],
  className,
  width = 300,
  dense = false,
  ariaLabel = 'Vendor switcher',
}: {
  value: MakerVendor;
  onChange: (next: MakerVendor) => void;
  extraOptions?: readonly VendorSwitcherExtraOption[];
  activeExtra?: string | null;
  onExtraSelect?: (value: string) => void;
  disabled?: boolean;
  hiddenVendors?: readonly MakerVendor[];
  className?: string;
  width?: number | `${number}%`;
  dense?: boolean;
  ariaLabel?: string;
}) {
  const extras = extraOptions ?? [];
  const extraValues = new Set(extras.map((item) => item.value));
  const currentValue = activeExtra && extraValues.has(activeExtra) ? activeExtra : value;
  const builtinOptions = AGENT_OPTIONS.filter((option) =>
    (!activeExtra && option.vendor === value) || !hiddenVendors.includes(option.vendor),
  ).map((option) => ({
    value: option.vendor as string,
    title: option.label,
    'aria-label': option.label,
    label: (
      <>
        <option.Mark size={dense ? 13 : 14} className="shrink-0" />
        <span className="translate-y-[0.5px] whitespace-nowrap">{option.label}</span>
      </>
    ),
  }));
  const pluginOptions = extras.map((item) => ({
    value: item.value,
    title: item.label,
    'aria-label': item.label,
    label: (
      <>
        {isGrokPluginOption(item) ? (
          <GrokMonochromeMark size={dense ? 13 : 14} />
        ) : (
          <PluginEngineIcon iconDataUrl={item.iconDataUrl} size={dense ? 13 : 14} />
        )}
        <span className="translate-y-[0.5px] whitespace-nowrap">{item.label}</span>
      </>
    ),
  }));
  return (
    <SegmentedControl
      role="tablist"
      aria-label={ariaLabel}
      value={currentValue}
      onValueChange={(next) => {
        if (next === currentValue) return;
        if (extraValues.has(next)) {
          onExtraSelect?.(next);
          return;
        }
        onChange(next as MakerVendor);
      }}
      disabled={disabled}
      className={className}
      fullWidth
      style={{ width }}
      density={dense ? 'sm' : 'md'}
      optionClassName={dense ? 'text-12 px-0' : 'text-14 px-0'}
      preserveMouseFocus
      options={[...builtinOptions, ...pluginOptions]}
    />
  );
}
