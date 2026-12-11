import type { CindyRegion } from '@cindy/maker-shared/brand-identity';

const CHINA_EDITION_PAGE = 'https://cindycn-open.workers.xd-sites.com';

export function feishuTaskLinkPage(region: CindyRegion): string | null {
  return region === 'cn' ? CHINA_EDITION_PAGE : null;
}
