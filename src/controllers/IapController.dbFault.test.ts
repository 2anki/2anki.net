import { vi, type Mock } from 'vitest';
import { Request, Response } from 'express';

import IapController from './IapController';
import ErrorHandler from '../routes/middleware/ErrorHandler';
import { RedeemAppleTransactionUseCase } from '../usecases/iap/RedeemAppleTransactionUseCase';

interface FakeResponse {
  headersSent: boolean;
  statusCode: number;
  body: unknown;
  locals: Record<string, unknown>;
  status: Mock;
  json: Mock;
}

const makeResponse = (): FakeResponse => {
  const state: FakeResponse = {
    headersSent: false,
    statusCode: 200,
    body: undefined,
    locals: { owner: 42 },
    status: vi.fn(),
    json: vi.fn(),
  };
  state.status = vi.fn((code: number) => {
    state.statusCode = code;
    return state;
  });
  state.json = vi.fn((body: unknown) => {
    state.body = body;
    state.headersSent = true;
    return state;
  });
  return state;
};

const makeRequest = () =>
  ({
    body: { jws: 'signed', product_id: 'daypass.24h' },
    path: '/api/iap/redeem',
    method: 'POST',
    query: {},
    files: [],
  }) as unknown as Request;

describe('IapController redeem when the database drops mid-query', () => {
  it('answers 500 with the generic body and no SQL', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const execute = vi
      .fn()
      .mockRejectedValue(
        new Error('select 1 - Connection terminated unexpectedly')
      );
    const controller = new IapController({
      execute,
    } as unknown as RedeemAppleTransactionUseCase);
    const req = makeRequest();
    const res = makeResponse();

    const failure = await controller
      .redeem(req, res as unknown as Response)
      .then(
        () => null,
        (err: Error) => err
      );
    expect(failure).toBeInstanceOf(Error);
    await ErrorHandler(res as unknown as Response, req, failure as Error);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      code: 'unknown',
      message:
        'Something broke on our end. Try again, and if it keeps failing, email support@2anki.net.',
    });
    expect(JSON.stringify(res.body)).not.toContain('select 1');
    errorSpy.mockRestore();
  });
});
