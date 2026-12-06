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
  /** `antigravity` (agy's own sign-in) or a Google account added to Agy (`antigravity-<8 chars>`). */
  providerId: string;
  connected: boolean;
  status: 'ready' | 'unavailable';
  snapshot: AntigravityQuotaSnapshot | null;
}

/** Whether an Agy quota group (e.g. `Gemini Models`, `Claude and GPT models`) limits this model. */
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
