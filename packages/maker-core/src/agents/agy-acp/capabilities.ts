import type { Capabilities, CapabilityStatus, EffortDescriptor, ModelDescriptor, PermissionModeDescriptor } from '../../types/capabilities.js';
import type { Effort, PermissionMode } from '../../types/common.js';
import type { AcpConfigOption, AcpInitializeResult } from './protocol.js';

const NOT_IMPLEMENTED: CapabilityStatus = { supported: false, reason: 'not-implemented' };
const SDK_MISSING: CapabilityStatus = { supported: false, reason: 'sdk-missing', upstreamRef: 'Agent Client Protocol v1' };
const SUPPORTED: CapabilityStatus = { supported: true };

const MAPPABLE_EFFORTS: readonly Effort[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

export const ACP_PERMISSION_MODES: readonly PermissionModeDescriptor[] = [
  {
    id: 'ask',
    displayName: 'Ask each time',
    description: 'Every permission request from the agent is shown to you for a decision.',
  },
  {
    id: 'bypassPermissions',
    displayName: 'Full access',
    description: 'Permission requests from the agent are approved automatically. Use only for trusted tasks.',
  },
];

export const ACP_SUPPORTED_PERMISSION_MODES: ReadonlySet<PermissionMode> = new Set(ACP_PERMISSION_MODES.map((mode) => mode.id));

const MAPPABLE_MODES: readonly PermissionMode[] = ['ask', 'default', 'acceptEdits', 'auto', 'plan'];

function modeKey(value: string): string {
  return value.toLowerCase().replace(/[-_\s]/g, '');
}

export function findModeOption(options: readonly AcpConfigOption[]): AcpConfigOption | undefined {
  return options.find((option) => option.type === 'select' && option.category === 'mode')
    ?? options.find((option) => option.type === 'select' && option.id === 'mode');
}

export interface MappedAcpMode {
  mode: PermissionMode;
  value: string;
  name: string;
}

export function mapModeValues(option: AcpConfigOption | undefined): MappedAcpMode[] {
  if (!option) return [];
  const out: MappedAcpMode[] = [];
  for (const entry of option.options) {
    const mode = MAPPABLE_MODES.find((candidate) => modeKey(candidate) === modeKey(entry.value));
    if (mode && !out.some((mapped) => mapped.mode === mode)) out.push({ mode, value: entry.value, name: entry.name });
  }
  return out;
}

export function acpPermissionModes(options: readonly AcpConfigOption[]): PermissionModeDescriptor[] {
  const agentModes = mapModeValues(findModeOption(options));
  if (agentModes.length === 0) return [...ACP_PERMISSION_MODES];
  const fullAccess = ACP_PERMISSION_MODES.find((mode) => mode.id === 'bypassPermissions')!;
  return [...agentModes.map((mapped) => ({ id: mapped.mode, displayName: mapped.name })), fullAccess];
}

export function findModelOption(options: readonly AcpConfigOption[]): AcpConfigOption | undefined {
  return options.find((option) => option.type === 'select' && option.category === 'model')
    ?? options.find((option) => option.type === 'select' && option.id === 'model');
}

export function findEffortOption(options: readonly AcpConfigOption[]): AcpConfigOption | undefined {
  return options.find((option) => option.type === 'select' && option.category === 'thought_level')
    ?? options.find((option) => option.type === 'select' && (option.id === 'reasoning_effort' || option.id === 'thought_level'));
}

export interface AcpEffortMapping {
  effort: Effort;
  value: string;
  name: string;
}

export function mapEffortValues(option: AcpConfigOption | undefined): AcpEffortMapping[] {
  if (!option) return [];
  const out: AcpEffortMapping[] = [];
  for (const entry of option.options) {
    const effort = MAPPABLE_EFFORTS.find((candidate) => candidate === entry.value.toLowerCase());
    if (effort && !out.some((mapped) => mapped.effort === effort)) out.push({ effort, value: entry.value, name: entry.name });
  }
  return out;
}

export function currentEffort(option: AcpConfigOption | undefined): Effort | null {
  if (!option || typeof option.currentValue !== 'string') return null;
  const value = option.currentValue;
  return mapEffortValues(option).find((mapped) => mapped.value === value)?.effort ?? null;
}

export function describeAcpModels(
  options: readonly AcpConfigOption[],
  modelContextWindows?: ReadonlyMap<string, number>,
): ModelDescriptor[] {
  const modelOption = findModelOption(options);
  if (!modelOption) return [];
  const effortMappings = mapEffortValues(findEffortOption(options));
  const selected = typeof modelOption.currentValue === 'string' ? modelOption.currentValue : undefined;
  return modelOption.options.map((entry) => {
    const isSelected = entry.value === selected;
    const efforts = isSelected ? effortMappings.map((mapped) => mapped.effort) : [];
    const knownWindow = modelContextWindows?.get(entry.value);
    return {
      id: entry.value,
      displayName: entry.name,
      ...(entry.description ? { description: entry.description } : {}),
      ...(entry.group ? { group: entry.group } : {}),
      contextWindow: knownWindow && knownWindow > 0 ? knownWindow : 0,
      efforts,
      defaultEffort: isSelected ? currentEffort(findEffortOption(options)) : null,
      ...(isSelected ? {} : { effortsUnknown: true }),
      supportsFastMode: false,
    };
  });
}

export interface AcpCapabilitiesContext {
  manualCompactSupported?: boolean;
  modelContextWindows?: ReadonlyMap<string, number>;
}

export function buildAcpCapabilities(
  init: AcpInitializeResult,
  options: readonly AcpConfigOption[],
  context?: AcpCapabilitiesContext,
): Capabilities {
  const modelOption = findModelOption(options);
  const permissionModes = acpPermissionModes(options);
  const effortLevels: EffortDescriptor[] = mapEffortValues(findEffortOption(options))
    .map((mapped) => ({ id: mapped.effort, displayName: mapped.name }));
  const { promptCapabilities } = init.agentCapabilities;
  return {
    switchModel: modelOption && modelOption.options.length > 0 ? SUPPORTED : SDK_MISSING,
    availableModels: describeAcpModels(options, context?.modelContextWindows),
    hasFastMode: false,
    effort: effortLevels.length > 0 ? SUPPORTED : SDK_MISSING,
    effortLevels,
    reasoningDisplay: ['full'],
    permissionModes,
    setPermissionModeMidSession: SUPPORTED,
    planMode: permissionModes.some(mode => mode.id === 'plan') ? SUPPORTED : SDK_MISSING,
    multimodal: {
      text: SUPPORTED,
      image: promptCapabilities.image ? SUPPORTED : SDK_MISSING,
      file: SUPPORTED,
    },
    fork: SDK_MISSING,
    rewind: SDK_MISSING,
    sessionTree: SDK_MISSING,
    abort: SUPPORTED,
    sameTurnSteer: SDK_MISSING,
    memory: { supported: SDK_MISSING },
    extraDirs: NOT_IMPLEMENTED,
    writableDirs: NOT_IMPLEMENTED,
    sessionHtmlExport: SDK_MISSING,
    manualCompact: context?.manualCompactSupported ? SUPPORTED : SDK_MISSING,
  };
}
