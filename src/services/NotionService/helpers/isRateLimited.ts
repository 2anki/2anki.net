import {
  APIErrorCode,
  APIResponseError,
  UnknownHTTPResponseError,
} from '@notionhq/client';

export function isRateLimited(
  error: unknown
): error is APIResponseError | UnknownHTTPResponseError {
  if (error instanceof APIResponseError) {
    return error.code === APIErrorCode.RateLimited;
  }
  return error instanceof UnknownHTTPResponseError && error.status === 429;
}
