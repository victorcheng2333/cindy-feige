/**
 * Features the vendored managed launch turns off with its own
 * `--disable-features` switch (`buildOpenClawChromeLaunchArgs`).
 */
const MANAGED_CHROME_DEFAULT_DISABLED_FEATURES = ['Translate', 'MediaRouter'] as const;

/**
 * `--disable-features` switch for host `extraArgs` that turns off `features`
 * on top of the managed launch defaults.
 *
 * Chromium honours only the LAST `--disable-features` on its command line
 * (checked on Chrome 158), and host `extraArgs` are appended after the vendored
 * switch. A host switch naming only its own feature would turn the defaults
 * back on, so it has to repeat them.
 */
export function managedChromeDisableFeaturesArg(features: readonly string[]): string {
  const merged = new Set<string>([...MANAGED_CHROME_DEFAULT_DISABLED_FEATURES, ...features]);
  return `--disable-features=${[...merged].join(',')}`;
}
