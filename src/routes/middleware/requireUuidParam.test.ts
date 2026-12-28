import type { Request, Response } from 'express';
import { vi } from 'vitest';

import { requireUuidParam } from './requireUuidParam';

class ProbeNotFound extends Error {}

function run(params: Record<string, unknown>) {
  const next = vi.fn();
  const middleware = requireUuidParam('id', () => new ProbeNotFound());
  middleware({ params } as unknown as Request, {} as Response, next);
  return next;
}

describe('requireUuidParam', () => {
  it.each([
    '3f1c2b9a-4d5e-4f60-8a7b-1c2d3e4f5a6b',
    '3F1C2B9A-4D5E-4F60-8A7B-1C2D3E4F5A6B',
  ])('passes %s through', (id) => {
    const next = run({ id });

    expect(next).toHaveBeenCalledWith();
  });

  it('lowercases an uppercase uuid so storage keys match the stored id', () => {
    const params: Record<string, unknown> = {
      id: '3F1C2B9A-4D5E-4F60-8A7B-1C2D3E4F5A6B',
    };

    run(params);

    expect(params.id).toBe('3f1c2b9a-4d5e-4f60-8a7b-1c2d3e4f5a6b');
  });

  it.each([
    ['a word', 'not-a-uuid'],
    ['a number', '123'],
    [
      'a uuid with a trailing character',
      '3f1c2b9a-4d5e-4f60-8a7b-1c2d3e4f5a6bx',
    ],
    ['an undashed uuid', '3f1c2b9a4d5e4f608a7b1c2d3e4f5a6b'],
    ['an empty string', ''],
  ])('hands %s to the error funnel as not found', (_label, id) => {
    const next = run({ id });

    expect(next).toHaveBeenCalledWith(expect.any(ProbeNotFound));
  });

  it('treats a missing param as not found', () => {
    const next = run({});

    expect(next).toHaveBeenCalledWith(expect.any(ProbeNotFound));
  });
});
