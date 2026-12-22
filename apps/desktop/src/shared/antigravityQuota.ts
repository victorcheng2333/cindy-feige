export interface AntigravityQuotaWindow {
  group: string;
  minutes: 300 | 10080;
  remaining: number;
  resetsAtMs: number | null;
}

export interface AntigravityQuotaSnapshot {
  windows: AntigravityQuotaWindow[];
  fetchedAtMs: number;
}

export interface AntigravitySubscriptionUsageRead {
  providerId: string;
  connected: boolean;
  status: 'ready' | 'unavailable';
  snapshot: AntigravityQuotaSnapshot | null;
  identity?: string;
  plan?: string;
}

export function matchAntigravityQuotaGroup(groupName: string, modelId?: string | null): boolean {
  const model = (modelId ?? '').trim().toLowerCase();
  const group = groupName.trim().toLowerCase();
  if (!model || !group) return false;
  if (model.includes('claude')) return group.includes('claude');
  if (model.includes('gpt') || model.includes('oss')) return group.includes('gpt') || group.includes('openai');
  if (model.includes('flash')) return group.includes('flash') || group.includes('gemini');
  if (model.includes('gemini') || model.includes('orchestrator')) {
    return group.includes('gemini') || group.includes('pro');
  }
  return false;
}

export function selectAntigravityQuotaWindowsForModel(
  windows: readonly AntigravityQuotaWindow[],
  modelId?: string | null,
): AntigravityQuotaWindow[] {
  if (!windows.length) return [];
  const normalized = (modelId ?? '').trim().toLowerCase();
  if (!normalized || normalized === 'default') {
    const groups = new Set(windows.map(row => row.group));
    return groups.size === 1 ? [...windows] : [];
  }
  const isFlashModel = normalized.includes('flash');
  const hasFlashGroup = windows.some(row => row.group.toLowerCase().includes('flash'));
  const hasNonFlashGeminiGroup = windows.some(
    row => !row.group.toLowerCase().includes('flash') && matchAntigravityQuotaGroup(row.group, modelId),
  );
  return windows.filter(row => {
    if (!matchAntigravityQuotaGroup(row.group, modelId)) return false;
    const isFlashGroup = row.group.toLowerCase().includes('flash');
    if (isFlashModel && hasFlashGroup && !isFlashGroup) return false;
    if (!isFlashModel && isFlashGroup && hasNonFlashGeminiGroup) return false;
    return true;
  });
}
