function queue(limit: number) {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running < limit) running++;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try { return await task(); }
    finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

export const runClaudeControlRead = queue(2);
export const runClaudeModelProbe = queue(1);
