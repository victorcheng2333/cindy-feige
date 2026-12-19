import { describe, expect, it, vi } from 'vitest';
import { readSidebarPage } from './sidebar-page-reads.js';

describe('sidebar temporary pages', () => {
  it('releases the last tab before an unsuccessful open finishes reporting its failure', async () => {
    vi.useFakeTimers();
    const failed = Promise.withResolvers<void>();
    try {
      const scope = {};
      const closed: string[] = [];
      const runs = ['1', '2', '3', ''].map(id => readSidebarPage(
        scope,
        async () => ({ targetId: id }),
        async page => {
          if (!page.targetId) await failed.promise;
          return page.targetId;
        },
        async page => { closed.push(page.targetId); },
      ));
      await vi.advanceTimersByTimeAsync(0);
      expect(closed).toEqual(['1', '2', '3']);
      expect(vi.getTimerCount()).toBe(0);
      failed.resolve();
      expect(await Promise.all(runs)).toEqual(['1', '2', '3', '']);
    } finally {
      failed.resolve();
      vi.useRealTimers();
    }
  });

  it('closes the last page when every replacement fails, without waiting for a timeout', async () => {
    vi.useFakeTimers();
    try {
      const scope = {};
      const events: string[] = [];
      const runs = Array.from({ length: 6 }, (_, index) => readSidebarPage(
        scope,
        async () => {
          events.push('open' + index);
          if (index === 4) throw new Error('unreachable');
          return { targetId: index < 3 ? String(index) : undefined };
        },
        async page => page.targetId,
        async page => { events.push('close' + page.targetId); },
      ));
      const results = await Promise.allSettled(runs);
      expect(results.map(result => result.status)).toEqual([
        'fulfilled', 'fulfilled', 'fulfilled', 'fulfilled', 'rejected', 'fulfilled',
      ]);
      expect(events.slice(-2)).toEqual(['open5', 'close2']);
      expect(events.filter(event => event.startsWith('close'))).toHaveLength(3);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds the wait for a stalled replacement and isolates other chat scopes', async () => {
    vi.useFakeTimers();
    try {
      const scope = {};
      const pending = Promise.withResolvers<{ targetId: string }>();
      const closed: string[] = [];
      const run = (lease: object, id: string) => readSidebarPage(
        lease,
        async () => id === 'slow' ? pending.promise : { targetId: id },
        async page => page.targetId,
        async page => { closed.push(page.targetId); },
      );
      const tasks = ['1', '2', '3', 'slow'].map(id => run(scope, id));
      await vi.advanceTimersByTimeAsync(0);
      expect(closed).toEqual(['1', '2']);
      await run({}, 'other');
      expect(closed).toEqual(['1', '2', 'other']);
      await vi.advanceTimersByTimeAsync(3000);
      expect(closed.at(-1)).toBe('3');
      pending.resolve({ targetId: '4' });
      expect(await Promise.all(tasks)).toEqual(['1', '2', '3', '4']);
      expect(closed).toEqual(['1', '2', 'other', '3', '4']);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
