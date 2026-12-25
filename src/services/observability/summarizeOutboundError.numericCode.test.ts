import { summarizeOutboundError } from './summarizeOutboundError';

describe('summarizeOutboundError with a numeric code', () => {
  it('reads a SendGrid-style numeric code as the status', () => {
    const error = Object.assign(new Error('Bad Request'), { code: 400 });

    expect(summarizeOutboundError(error)).toMatchObject({
      status: 400,
      code: null,
    });
  });

  it('prefers response.status over a numeric code', () => {
    const error = Object.assign(new Error('Too Many Requests'), {
      code: 400,
      response: { status: 429 },
    });

    expect(summarizeOutboundError(error).status).toBe(429);
  });

  it('keeps a string code as the code and leaves status empty', () => {
    const error = Object.assign(new Error('reset'), { code: 'ECONNRESET' });

    expect(summarizeOutboundError(error)).toMatchObject({
      status: null,
      code: 'ECONNRESET',
    });
  });
});
