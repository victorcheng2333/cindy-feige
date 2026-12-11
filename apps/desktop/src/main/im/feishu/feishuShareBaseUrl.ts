import { CURRENT_CINDY_REGION } from '../../../shared/brandRegion.js';
import { feishuTaskLinkPage } from './feishuTaskLinkPage.js';

export function buildFeishuShareBaseUrl(): string | null {
  return feishuTaskLinkPage(CURRENT_CINDY_REGION);
}
