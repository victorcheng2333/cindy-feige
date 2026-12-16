import { compactModelDisplayName } from '@cindy/model-providers';
import { imText } from '../im/shared/imText.js';
import type { SessionRuntimeRouteChange } from '../maker-ipc/sessionRuntimeControl.js';

const MAX_PENDING_NOTICES = 500;

export interface CompanionRouteNotice {
  at: string;
  model: string | null;
  device: string | null;
}

export async function readCompanionRouteNotice(
  change: SessionRuntimeRouteChange | null,
  names: {
    model(id: string): Promise<string | null>;
    device(id: string | null): string | null;
  },
): Promise<CompanionRouteNotice | null> {
  if (change?.by !== 'config-sync' || change.reason !== 'config-sync') return null;
  const { from, to, at } = change;
  const model = to.model && to.model !== from.model
    ? compactModelDisplayName(await names.model(to.model).catch(() => null)) ?? to.model
    : null;
  const device = to.agentDeviceId !== from.agentDeviceId ? names.device(to.agentDeviceId) : null;
  return model || device ? { at, model, device } : null;
}

function routeText({ model, device }: CompanionRouteNotice): string {
  if (model && device) return imText('imBot.text.hook.dispatch.companionModelAndDeviceChanged', { model, device });
  return model
    ? imText('imBot.text.hook.dispatch.companionModelChanged', { model })
    : imText('imBot.text.hook.dispatch.companionDeviceChanged', { device: device! });
}

export function createReplyNotices(deps: {
  companionRoute?(sessionId: string): Promise<CompanionRouteNotice | null>;
  taskLink?(sessionId: string): string;
  log: { warn(msg: string): void };
}) {
  const replaced = new Map<string, string>();
  const announced = new Map<string, string>();
  const remember = (map: Map<string, string>, key: string, value: string) => {
    map.delete(key);
    map.set(key, value);
    if (map.size > MAX_PENDING_NOTICES) map.delete(map.keys().next().value!);
  };
  return {
    startedAfterIdle(sessionId: string, previousSessionId: string): void {
      remember(replaced, sessionId, previousSessionId);
    },
    async decorate(sessionId: string, finalText: string, companion: boolean): Promise<string> {
      if (!finalText.trim()) return finalText;
      const lines: string[] = [];
      const previous = replaced.get(sessionId);
      if (previous) {
        replaced.delete(sessionId);
        lines.push(deps.taskLink
          ? imText('imBot.text.hook.dispatch.idleNewTask', { link: deps.taskLink(previous) })
          : imText('imBot.text.hook.dispatch.idleNewTaskNoLink'));
      }
      if (companion && deps.companionRoute) {
        try {
          const route = await deps.companionRoute(sessionId);
          if (route && announced.get(sessionId) !== route.at) {
            remember(announced, sessionId, route.at);
            lines.push(routeText(route));
          }
        } catch (error) {
          deps.log.warn(`companion route notice skipped: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return lines.length > 0 ? `${lines.join('\n\n')}\n\n${finalText}` : finalText;
    },
    clear(): void {
      replaced.clear();
      announced.clear();
    },
  };
}
