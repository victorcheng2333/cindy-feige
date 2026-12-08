export const BUILTIN_THEME_FAMILIES = [
  { id: 'cindy', name: 'Cindy' }, { id: 'cindy-gray', name: 'Cindy Gray' },
  { id: 'default', name: 'Classic' },
  { id: 'atom-one', name: 'Atom One' }, { id: 'solarized-light', name: 'Solarized Light' },
  { id: 'eclipse', name: 'Eclipse' }, { id: 'monokai-pro', name: 'Monokai Pro' },
  { id: 'github', name: 'GitHub' }, { id: 'material-ocean-hc', name: 'Material Ocean High Contrast' },
] as const;

const CINDY_SKIN_FAMILY_IDS: ReadonlySet<string> = new Set(['cindy', 'cindy-gray']);

export function isCindySkinFamily(familyId: string): boolean {
  return CINDY_SKIN_FAMILY_IDS.has(familyId);
}
