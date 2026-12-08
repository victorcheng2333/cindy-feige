import type { JPushLifecycle } from './jpushLifecycle';

export let jpushLifecycle: JPushLifecycle | null = null;
export let jpushEnabled = false;
export function installJPushRuntime(value: JPushLifecycle | null) {
  jpushLifecycle = value;
  jpushEnabled = value !== null;
}
