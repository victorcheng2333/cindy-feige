/**
 * 对方任务带来的工作上下文档位(tokens) → 本机内置引擎的启动参数。
 *
 * 线路(订阅账号、目录上限、模型级上限)属于本机：控制端的目录里可能根本没有这条线路，所以控制端
 * 原样带来已保存的档位(sessionContextBudgetCore.ts)，这里按本机的线路收敛后再交给引擎 —— 引擎按
 * 「已收敛」信任这个值。收敛不出值时不带预算，引擎用本机默认窗口。插件引擎不走这里。
 */
import type { StartSessionOptions } from '@cindy/maker-core';
import type { RemoteAgentKind } from '@cindy/device-link';
import type { Catalog } from '@cindy/model-providers';

import type { SessionContextBudgetOpts } from '../../maker-host/sessionContextBudgetCore.js';

export interface HostedContextWindowBudgetDeps {
  catalog: () => Pick<Catalog, 'providers'>;
  /** 本机为这次托管任务绑定的线路(受邀者与本账号的托管任务都在启动前绑定)。 */
  sessionProvider: (hostSessionId: string) => string | null;
  settle: (sessionId: string, opts: SessionContextBudgetOpts, catalog: Pick<Catalog, 'providers'>) => Promise<void>;
}

export async function applyHostedContextWindowBudget(
  input: { kind: RemoteAgentKind; hostSessionId: string; options: { contextWindowBudget?: number } },
  opts: StartSessionOptions,
  deps: HostedContextWindowBudgetDeps,
): Promise<void> {
  delete opts.contextWindowBudget;
  const requested = input.options.contextWindowBudget;
  if (requested === undefined) return;
  const target: SessionContextBudgetOpts = {
    agentKind: input.kind,
    model: opts.model,
    providerId: deps.sessionProvider(input.hostSessionId) ?? opts.providerId ?? null,
    contextWindowBudget: requested,
  };
  await deps.settle(input.hostSessionId, target, deps.catalog());
  if (typeof target.contextWindowBudget === 'number') opts.contextWindowBudget = target.contextWindowBudget;
}
