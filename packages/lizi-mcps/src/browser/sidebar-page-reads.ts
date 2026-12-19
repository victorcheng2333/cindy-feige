const LIMIT = 3;
const GROUP_HANDOFF_TIMEOUT_MS = 3000;

interface ReadPool {
  active: number;
  reading: number;
  replacements: number;
  waiting: Array<() => void>;
  releaseLastTab?: () => void;
}

const pools = new WeakMap<object, ReadPool>();

function waitForReplacement(pool: ReadPool): Promise<void> {
  return new Promise(resolve => {
    const release = () => {
      clearTimeout(timer);
      pool.releaseLastTab = undefined;
      resolve();
    };
    const timer = setTimeout(release, GROUP_HANDOFF_TIMEOUT_MS);
    pool.releaseLastTab = release;
  });
}

export async function readSidebarPage<Page extends { targetId?: string }, Result>(
  scope: object,
  open: () => Promise<Page>,
  read: (page: Page) => Promise<Result>,
  close: (page: Page) => Promise<void>,
): Promise<Result> {
  let pool = pools.get(scope);
  if (!pool) {
    pool = { active: 0, reading: 0, replacements: 0, waiting: [] };
    pools.set(scope, pool);
  }
  const queued = pool.active === LIMIT;
  if (queued) await new Promise<void>(resolve => pool.waiting.push(resolve));
  else pool.active++;
  try {
    let page: Page;
    try {
      page = await open();
    } finally {
      if (queued) pool.replacements--;
    }
    if (!page.targetId) {
      if (!pool.replacements && !pool.waiting.length) pool.releaseLastTab?.();
      return await read(page);
    }
    pool.reading++;
    pool.releaseLastTab?.();
    try {
      return await read(page);
    } finally {
      pool.reading--;
      if (!pool.reading && (pool.waiting.length || pool.replacements)) await waitForReplacement(pool);
      await close(page);
    }
  } finally {
    const next = pool.waiting.shift();
    if (next) {
      pool.replacements++;
      next();
    } else {
      if (!pool.replacements) pool.releaseLastTab?.();
      if (--pool.active === 0) pools.delete(scope);
    }
  }
}
