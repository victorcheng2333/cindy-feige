import { ipcMain } from 'electron';

import { assertTrustedAppRendererEvent } from './security/trustedAppRenderer';

export const RESUME_INTERRUPTED_TASKS_ARG = '--resume-interrupted-tasks';

export function createLaunchResumeInterruptedTasks(argv: readonly string[]) {
  let pending = argv.includes(RESUME_INTERRUPTED_TASKS_ARG);
  return {
    consume(): boolean {
      const value = pending;
      pending = false;
      return value;
    },
  };
}

export function initLaunchResumeInterruptedTasks(argv: readonly string[] = process.argv): void {
  const state = createLaunchResumeInterruptedTasks(argv);
  ipcMain.handle('app-launch:consume-resume-interrupted-tasks', (event) => {
    assertTrustedAppRendererEvent(event);
    return state.consume();
  });
}
