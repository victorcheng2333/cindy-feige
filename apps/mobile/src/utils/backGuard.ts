import type { useRouter } from 'expo-router';

type Router = ReturnType<typeof useRouter>;

/**
 * 有守卫的返回导航。
 * ---------------------------------------------------------------------------
 * 返回栈为空时(deep link 冷启动直接进内页、界面卡顿时连续点返回等)裸调
 * `router.back()` 会派发一个没人处理的 GO_BACK action:dev 构建弹红色报错
 * "The action 'GO_BACK' was not handled by any navigator",生产构建静默无操作,
 * 用户感知为"点返回没反应"。此处统一守卫:能返回就返回,否则 replace 到
 * fallback 路由,保证任何时刻点返回都有确定去向。
 */
export function goBackGuarded(router: Router, fallback: Parameters<Router['replace']>[0] = '/'): void {
  const canGoBack = (router as { canGoBack?: () => boolean }).canGoBack?.() === true;
  if (canGoBack) {
    router.back();
    return;
  }
  router.replace(fallback);
}

export interface StackStateLike<T extends { name: string } = { key?: string; name: string; params?: object }> {
  index: number;
  routes: readonly T[];
  routeNames?: readonly string[];
  key?: string;
  type?: string;
  routeKeySeq?: number;
  stale?: boolean;
}

/**
 * 冷启动深链直达内页时，导航栈里只有目标页本身，iOS 原生侧滑返回手势没有上一页可退。
 * 保留目标页原 route 对象（含 key/params，不重挂、不触发推入动画），仅把首页 `index`
 * 补插到栈底，使系统侧滑返回与返回按钮一致地回到首页。
 */
export function coldStartWithHomeUnderneath<T extends { name: string }>(
  state: StackStateLike<T> | undefined,
  expectedRouteName: string,
) {
  if (!state || state.index !== 0 || state.routes.length !== 1) return null;
  const current = state.routes[0];
  if (!current || current.name !== expectedRouteName) return null;
  if (state.routeNames && !state.routeNames.includes('index')) return null;
  return {
    ...state,
    stale: false as const,
    index: 1,
    routes: [{ name: 'index' }, current],
  };
}
