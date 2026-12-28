import type express from 'express';

import { hashIp, ipRateLimitBucket } from '../rateLimit/ipHelpers';
import { conversionReadOwner, requestReadOwner } from './htmlReadOwner';

function request(ip: string): express.Request {
  return { ip, headers: {} } as unknown as express.Request;
}

function response(owner?: string): express.Response {
  return { locals: { owner } } as unknown as express.Response;
}

describe('requestReadOwner', () => {
  it('keys a signed-in request by its user id', () => {
    expect(requestReadOwner(request('203.0.113.7'), response('42'))).toBe(
      'user:42'
    );
  });

  it('keys a signed-out request by its hashed address', () => {
    expect(requestReadOwner(request('203.0.113.7'), response())).toBe(
      `ip:${hashIp(ipRateLimitBucket('203.0.113.7'))}`
    );
  });

  it('gives two signed-out addresses different keys', () => {
    expect(requestReadOwner(request('203.0.113.7'), response())).not.toBe(
      requestReadOwner(request('198.51.100.2'), response())
    );
  });
});

describe('conversionReadOwner', () => {
  it.each([
    [{ userId: 42, anonymousPassId: 9 }, 'user:42'],
    [{ userId: null, anonymousPassId: 9 }, 'pass:9'],
    [{ userId: null, anonymousPassId: null }, 'lane:claudeDocument'],
    [undefined, 'lane:claudeDocument'],
  ])('keys the conversion of %o as %s', (attribution, key) => {
    expect(conversionReadOwner('claudeDocument', attribution)).toBe(key);
  });
});
