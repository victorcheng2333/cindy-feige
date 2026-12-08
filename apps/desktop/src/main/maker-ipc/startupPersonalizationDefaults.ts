export function applyMainStartupPersonalizationDefaults(
  opts: {
    userPrompt?: string;
    makerMemoryEnabled?: boolean;
    reviewMode?: true;
    deviceHosted?: unknown;
  },
  defaults: {
    readUserPrompt: () => string;
    readMakerMemoryEnabled: () => boolean;
  },
): void {
  if (opts.reviewMode === true || opts.deviceHosted) return;
  if (opts.userPrompt === undefined) {
    const persistedPrompt = defaults.readUserPrompt();
    if (persistedPrompt) opts.userPrompt = persistedPrompt;
  }
  if (opts.makerMemoryEnabled === undefined) {
    opts.makerMemoryEnabled = defaults.readMakerMemoryEnabled();
  }
}
