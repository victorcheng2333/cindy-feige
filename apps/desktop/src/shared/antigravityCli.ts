export interface AntigravityCliState {
  version: string | null;
  latestVersion: string | null;
  updateAvailable: boolean;
  checkedAt: number | null;
  checkFailed: boolean;
}
