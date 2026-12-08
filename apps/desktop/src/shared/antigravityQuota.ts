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
