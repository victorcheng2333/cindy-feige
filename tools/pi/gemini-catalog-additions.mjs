export function applyVertexArgonAddition(providers) {
  const rows = providers['google-vertex'] ??= [];
  if (rows.some(row => row.id === 'gemini-4-argon')) return;
  rows.push({
    id: 'gemini-4-argon', name: 'Gemini 4 Argon', provider: 'google-vertex',
    api: 'google-vertex', nativeApi: 'google-generative-ai',
    baseUrl: 'https://{location}-aiplatform.googleapis.com',
    contextWindow: 1048576, maxTokens: 65536,
    cost: { input: 2, output: 10, cacheRead: 0.1 },
    input: ['text', 'image'], reasoning: true, reasoningRequired: true,
    supportsToolCalls: true, defaultEffort: 'medium',
    thinkingLevelMap: { off: null, minimal: null, low: 'LOW', medium: 'MEDIUM', high: 'HIGH', xhigh: null, max: null },
  });
}
