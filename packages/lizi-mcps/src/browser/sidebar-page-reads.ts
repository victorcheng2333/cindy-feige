const LIMIT = 3;
const pools = new WeakMap<object, { active: number; waiting: Array<() => void> }>();

export async function withSidebarReadSlot<T>(scope: object, run: () => Promise<T>): Promise<T> {
  let pool = pools.get(scope);
  if (!pool) {
    pool = { active: 0, waiting: [] };
    pools.set(scope, pool);
  }
  if (pool.active < LIMIT) pool.active++;
  else await new Promise<void>(resolve => pool.waiting.push(resolve));
  try {
    return await run();
  } finally {
    const next = pool.waiting.shift();
    if (next) next();
    else if (--pool.active === 0) pools.delete(scope);
  }
}
