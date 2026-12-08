let markForQuit: (() => void) | null = null;

export function setGoalQuitMarker(marker: (() => void) | null): void {
  markForQuit = marker;
}

export function markGoalsForQuit(): void {
  markForQuit?.();
}
