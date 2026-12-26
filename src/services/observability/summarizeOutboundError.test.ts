import { AxiosError, AxiosHeaders } from 'axios';
import { inspect } from 'node:util';
import Stripe from 'stripe';

import { summarizeOutboundError } from './summarizeOutboundError';

const CLIENT_SECRET = ['fixture', 'client', 'secret'].join('-');

const makeTokenExchangeError = (status: number, data: unknown): AxiosError => {
  const config = {
    url: 'https://api.notion.com/v1/oauth/token',
    auth: { username: 'fixture-client-id', password: CLIENT_SECRET },
    headers: new AxiosHeaders({ 'Content-Type': 'application/json' }),
  };
  const request = { _header: `Authorization: Basic ${CLIENT_SECRET}` };
  return new AxiosError(
    `Request failed with status code ${status}`,
    'ERR_BAD_REQUEST',
    config,
    request,
    { status, statusText: '', headers: {}, config, request, data }
  );
};

describe('summarizeOutboundError', () => {
  it('keeps the message, status and codes of a failed provider call', () => {
    const summary = summarizeOutboundError(
      makeTokenExchangeError(400, { error: 'invalid_grant' })
    );

    expect(summary).toEqual({
      message: 'Request failed with status code 400',
      status: 400,
      code: 'ERR_BAD_REQUEST',
      providerCode: 'invalid_grant',
      type: null,
      requestId: null,
    });
  });

  it('reads the Notion API error code from the response body', () => {
    const summary = summarizeOutboundError(
      makeTokenExchangeError(401, { object: 'error', code: 'unauthorized' })
    );

    expect(summary.providerCode).toBe('unauthorized');
  });

  it('never carries the request credentials', () => {
    const summary = summarizeOutboundError(
      makeTokenExchangeError(400, { error: 'invalid_client' })
    );

    expect(inspect(summary, { depth: null })).not.toContain(CLIENT_SECRET);
  });

  it('caps a provider code from an untrusted host', () => {
    const summary = summarizeOutboundError(
      makeTokenExchangeError(400, { error: 'x'.repeat(500) })
    );

    expect(summary.providerCode).toHaveLength(100);
  });

  it('summarizes a network error with no response', () => {
    const error = Object.assign(new Error('socket hang up'), {
      code: 'ECONNRESET',
    });

    expect(summarizeOutboundError(error)).toEqual({
      message: 'socket hang up',
      status: null,
      code: 'ECONNRESET',
      providerCode: null,
      type: null,
      requestId: null,
    });
  });

  it('keeps a secret field of escaped JSON out of the message', () => {
    const secret = 'fAkEsEcReT0aB1cD2eF3gH4';
    const error = new Error(
      `Upstream rejected {"body":"{\\"client_secret\\":\\"${secret}\\"}"}`
    );

    expect(summarizeOutboundError(error).message).toBe(
      'Upstream rejected {"body":"{\\"client_secret\\":\\"<redacted>\\"}"}'
    );
  });

  it('summarizes a thrown non-error value', () => {
    expect(summarizeOutboundError('boom')).toEqual({
      message: 'boom',
      status: null,
      code: null,
      providerCode: null,
      type: null,
      requestId: null,
    });
  });

  describe('a failed Stripe call', () => {
    const CUSTOMER_ID = 'cus_test123abc456';
    const REQUEST_ID = 'req_fAkE1aB2cD3eF4';
    const stripeError = () =>
      new Stripe.errors.StripeInvalidRequestError({
        message: `No such customer: '${CUSTOMER_ID}'`,
        type: 'invalid_request_error',
        code: 'resource_missing',
        statusCode: 404,
        requestId: REQUEST_ID,
      });

    it('reads the status code, error code, error type and request id', () => {
      expect(summarizeOutboundError(stripeError())).toMatchObject({
        status: 404,
        code: 'resource_missing',
        type: 'StripeInvalidRequestError',
        requestId: REQUEST_ID,
      });
    });

    it('keeps the Stripe object id out of the message', () => {
      const summary = summarizeOutboundError(stripeError());

      expect(summary.message).toBe("No such customer: '<stripe_id>'");
      expect(inspect(summary, { depth: null })).not.toContain(CUSTOMER_ID);
    });
  });
});
