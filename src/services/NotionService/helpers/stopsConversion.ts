import type NotionAPIWrapper from '../NotionAPIWrapper';
import { isRateLimited } from './isRateLimited';
import { isPageAccessLost } from './pageAccessLost';

export function stopsConversion(
  error: unknown,
  api: NotionAPIWrapper
): boolean {
  return isPageAccessLost(error) || (api.inConversion && isRateLimited(error));
}
