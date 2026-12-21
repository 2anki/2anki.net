import { APIErrorCode, LogLevel, type Logger } from '@notionhq/client';
import { isNotionDatabaseNotPageError } from './isNotionDatabaseNotPageError';
import { isNotionPageNotDatabaseError } from './isNotionPageNotDatabaseError';

const consoleLogger: Logger = (level, message, extraInfo) => {
  console[level](`@notionhq/client ${level}:`, message, extraInfo);
};

function isRateLimitedFailure(extraInfo: Record<string, unknown>): boolean {
  return extraInfo.code === APIErrorCode.RateLimited;
}

export function makeNotionClientLogger(base: Logger = consoleLogger): Logger {
  return (level, message, extraInfo) => {
    if (
      isNotionDatabaseNotPageError(extraInfo) ||
      isNotionPageNotDatabaseError(extraInfo)
    ) {
      return;
    }
    if (isRateLimitedFailure(extraInfo)) {
      base(LogLevel.DEBUG, message, extraInfo);
      return;
    }
    base(level, message, extraInfo);
  };
}
