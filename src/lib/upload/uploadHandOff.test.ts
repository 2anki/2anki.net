import type express from 'express';

import { markUploadsHandedOff, uploadsHandedOff } from './uploadHandOff';

function response(): express.Response {
  return {} as express.Response;
}

describe('uploadHandOff', () => {
  it('reports a response as handed off once it is marked', () => {
    const res = response();

    markUploadsHandedOff(res);

    expect(uploadsHandedOff(res)).toBe(true);
  });

  it('keeps an unmarked response unclaimed', () => {
    const marked = response();
    markUploadsHandedOff(marked);

    expect(uploadsHandedOff(response())).toBe(false);
  });
});
