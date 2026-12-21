import { vi } from 'vitest';
import { LogLevel } from '@notionhq/client';
import {
  makeNotionClientLogger,
  makeWithRetryNotionClientLogger,
} from './notionClientLogger';

const rateLimitedFailure = {
  code: 'rate_limited',
  message: 'You have been rate limited. Please try again later.',
  attempt: 0,
};

describe.each([
  { name: 'makeNotionClientLogger', make: makeNotionClientLogger },
  {
    name: 'makeWithRetryNotionClientLogger',
    make: makeWithRetryNotionClientLogger,
  },
])('$name', ({ make }) => {
  it.each([
    'Provided ID abc is a database, not a page. Use the retrieve database API instead.',
    'Provided ID abc is a page, not a database. Use the retrieve page API instead.',
  ])('drops the page/database probe miss the caller handles: %s', (message) => {
    const base = vi.fn();
    const logger = make(base);

    logger(LogLevel.WARN, 'request fail', {
      code: 'validation_error',
      message,
    });

    expect(base).not.toHaveBeenCalled();
  });

  it('passes every other request failure through', () => {
    const base = vi.fn();
    const logger = make(base);
    const extraInfo = {
      code: 'internal_server_error',
      message: 'Something went wrong.',
    };

    logger(LogLevel.WARN, 'request fail', extraInfo);

    expect(base).toHaveBeenCalledWith(LogLevel.WARN, 'request fail', extraInfo);
  });
});

describe('makeNotionClientLogger', () => {
  it('logs a rate_limited request failure at warn, since no withRetry reports it', () => {
    const base = vi.fn();
    const logger = makeNotionClientLogger(base);

    logger(LogLevel.WARN, 'request fail', rateLimitedFailure);

    expect(base).toHaveBeenCalledWith(
      LogLevel.WARN,
      'request fail',
      rateLimitedFailure
    );
  });
});

describe('makeWithRetryNotionClientLogger', () => {
  it('logs a rate_limited request failure at debug, since withRetry reports the retry', () => {
    const base = vi.fn();
    const logger = makeWithRetryNotionClientLogger(base);

    logger(LogLevel.WARN, 'request fail', rateLimitedFailure);

    expect(base).toHaveBeenCalledWith(
      LogLevel.DEBUG,
      'request fail',
      rateLimitedFailure
    );
  });
});
