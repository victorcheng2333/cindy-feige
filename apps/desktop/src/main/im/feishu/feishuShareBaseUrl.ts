import { getBuildClientEndpoint } from '../../clientEndpointsService.js';

export function buildFeishuShareBaseUrl(): string | null {
  try {
    return getBuildClientEndpoint('shareBaseUrl');
  } catch {
    return null;
  }
}
