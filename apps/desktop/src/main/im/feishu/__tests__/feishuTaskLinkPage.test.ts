import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { rewriteFeishuSessionLinks } from '@cindy/im';
import { describe, expect, it } from 'vitest';

import { feishuTaskLinkPage } from '../feishuTaskLinkPage';

const PAGE = path.resolve(__dirname, '../../../../../../../deploy/feishu-task-link/index.html');
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Lark/7.60.0';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/147.0 Mobile Safari/537.36 Lark/7.60.0';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/147.0.0.0 Safari/537.36 Lark/7.60.0';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/147.0.0.0 Safari/537.36 Lark/7.60.0';

function openButtonTarget(link: string, userAgent: string, platform = ''): string {
  const open = { href: '', textContent: '', addEventListener() {}, append() {} };
  const script = /<script>([\s\S]*?)<\/script>/.exec(readFileSync(PAGE, 'utf8'))![1];
  vm.runInNewContext(script, {
    URLSearchParams, Date, setTimeout: () => 0, addEventListener() {},
    navigator: { userAgent, platform, maxTouchPoints: userAgent === IPHONE ? 5 : 0 },
    location: { hash: new URL(link).hash, href: link },
    document: {
      hidden: false, addEventListener() {},
      getElementById: (id: string) => (id === 'open' ? open : { textContent: '', append() {} }),
      createElement: () => ({ textContent: '' }),
    },
  });
  return open.href;
}

describe('feishu task link page', () => {
  it.each([
    ['iPhone', IPHONE, 'iPhone', 'cindycn'],
    ['Android', ANDROID, 'Linux armv8l', 'cindycn'],
    ['Mac', MAC, 'MacIntel', 'cindy'],
    ['Windows', WINDOWS, 'Win32', 'cindy'],
  ])('opens a task sent to Feishu with the scheme Cindy registers on %s', (_name, userAgent, platform, scheme) => {
    const page = feishuTaskLinkPage('cn');
    const sent = rewriteFeishuSessionLinks('[任务](cindy://session/task-1?device=mac-1&message=m1)', page);
    const link = /\((https:[^)]+)\)/.exec(sent)?.[1];
    expect(link).toBe(`${page}/#session/task-1?device=mac-1&message=m1`);
    expect(openButtonTarget(link!, userAgent, platform)).toBe(`${scheme}://session/task-1?device=mac-1&message=m1`);
  });

  it('never opens a target outside the task link format', () => {
    for (const hash of ['#settings/im-bot', '#session/../evil', '#session/abc?redirect=https://evil.test', '#javascript:alert(1)']) {
      expect(openButtonTarget(`${feishuTaskLinkPage('cn')}/${hash}`, MAC, 'MacIntel')).toBe('cindy://focus/test');
    }
  });

  it.each(['global', 'dev'] as const)('keeps direct links in the %s edition, whose phone app uses another scheme', region => {
    expect(feishuTaskLinkPage(region)).toBeNull();
  });
});
