import { APIErrorCode, APIResponseError } from '@notionhq/client';

export function isRateLimited(error: unknown): error is APIResponseError {
  return (
    error instanceof APIResponseError && error.code === APIErrorCode.RateLimited
  );
}
