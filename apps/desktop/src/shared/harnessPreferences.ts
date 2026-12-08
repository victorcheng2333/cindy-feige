export interface HarnessPreferenceEntry {
  kind: string;
  registered: boolean;
  enabled: boolean;
}

export interface HarnessPreferencesView {
  harnesses: HarnessPreferenceEntry[];
}
