const MANAGED_CHROME_DEFAULT_DISABLED_FEATURES = ['Translate', 'MediaRouter'] as const;

export function managedChromeDisableFeaturesArg(features: readonly string[]): string {
  const merged = new Set<string>([...MANAGED_CHROME_DEFAULT_DISABLED_FEATURES, ...features]);
  return `--disable-features=${[...merged].join(',')}`;
}
