import type express from 'express';

import { isDirectLoopbackRequest } from './isDirectLoopbackRequest';

function request(
  remoteAddress: string,
  headers: Record<string, string> = {}
): express.Request {
  return { headers, socket: { remoteAddress } } as unknown as express.Request;
}

describe('isDirectLoopbackRequest', () => {
  it.each([
    ['127.0.0.1', {}, true],
    ['::1', {}, true],
    ['::ffff:127.0.0.1', {}, true],
    ['203.0.113.9', {}, false],
    ['127.0.0.1', { 'x-forwarded-for': '203.0.113.9' }, false],
    ['127.0.0.1', { 'x-forwarded-for': '' }, false],
  ])('from %s with %o is %s', (address, headers, expected) => {
    expect(
      isDirectLoopbackRequest(
        request(address, headers as Record<string, string>)
      )
    ).toBe(expected);
  });
});
