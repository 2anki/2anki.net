import { describe, expect, it } from 'vitest';
import {
  isOneAtATimeRefusal,
  isOneAtATimeRefusalResponse,
} from './oneAtATimeRefusal';

const REFUSAL = {
  reason: 'free_plan_one_at_a_time',
  code: 'free_plan_one_at_a_time',
};

describe('isOneAtATimeRefusal', () => {
  it.each([
    ['the refusal on a 402', 402, REFUSAL, true],
    ['the refusal code on another status', 409, REFUSAL, false],
    ['a monthly limit 402', 402, { code: 'monthly_limit' }, false],
    ['a body that is not an object', 402, 'free_plan_one_at_a_time', false],
    ['no body', 402, null, false],
  ])('%s', (_label, status, body, expected) => {
    expect(isOneAtATimeRefusal(status, body)).toBe(expected);
  });
});

describe('isOneAtATimeRefusalResponse', () => {
  it('reads the refusal from a 402 response', async () => {
    const response = new Response(JSON.stringify(REFUSAL), { status: 402 });
    await expect(isOneAtATimeRefusalResponse(response)).resolves.toBe(true);
  });

  it('is false for a 402 whose body is not JSON', async () => {
    const response = new Response('Payment required', { status: 402 });
    await expect(isOneAtATimeRefusalResponse(response)).resolves.toBe(false);
  });

  it('is false for an accepted conversion', async () => {
    const response = new Response('{}', { status: 202 });
    await expect(isOneAtATimeRefusalResponse(response)).resolves.toBe(false);
  });
});
