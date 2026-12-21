import { vi, type MockedClass, type MockedFunction } from 'vitest';
import express from 'express';

vi.mock('../../../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../../../services/EmailService/EmailService', () => ({
  getDefaultEmailService: vi.fn().mockReturnValue({}),
}));

vi.mock('../../../data_layer/UsersRepository');
vi.mock('../../../services/UsersService');

vi.mock('../../../lib/integrations/stripe', () => ({
  getStripe: vi.fn().mockReturnValue({
    customers: { retrieve: vi.fn() },
  }),
  updateStoreSubscription: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../services/SubscriptionService', () => ({
  __esModule: true,
  default: {
    findActiveStripeSubscriptions: vi.fn(),
  },
}));

import { handleUploadLimitError } from './handleUploadLimitError';
import { getDatabase } from '../../../data_layer';
import UsersService from '../../../services/UsersService';
import SubscriptionService from '../../../services/SubscriptionService';
import {
  getStripe,
  updateStoreSubscription,
} from '../../../lib/integrations/stripe';

const mockedFindActive =
  SubscriptionService.findActiveStripeSubscriptions as MockedFunction<
    typeof SubscriptionService.findActiveStripeSubscriptions
  >;
const mockedUpdateStoreSubscription = updateStoreSubscription as MockedFunction<
  typeof updateStoreSubscription
>;
const mockedStripe = getStripe() as any;

// A partial Stripe subscription: only the fields the handler reads.
function activeSubscription(id: string, customer: string) {
  return { id, customer, status: 'active' } as unknown as Awaited<
    ReturnType<typeof SubscriptionService.findActiveStripeSubscriptions>
  >[number];
}

function mockResponse(owner?: string): express.Response {
  return {
    locals: { owner },
    redirect: vi.fn(),
  } as unknown as express.Response;
}

function mockRequest(): express.Request {
  return {} as express.Request;
}

describe('handleUploadLimitError', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // clearAllMocks keeps implementations, and these are assigned or set
    // per test, so put each back to a neutral default so one test's lookup
    // or Stripe failure cannot leak into the next.
    (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
      vi.fn();
    mockedFindActive.mockReset();
    mockedStripe.customers.retrieve.mockReset();
    mockedUpdateStoreSubscription.mockReset();
    mockedUpdateStoreSubscription.mockResolvedValue(undefined as never);
    // A once-queued stub from a test that failed early must not leak.
    vi.mocked(getDatabase).mockReset();
    vi.mocked(getDatabase).mockReturnValue({} as never);
    vi.mocked(getStripe).mockReset();
    vi.mocked(getStripe).mockReturnValue(mockedStripe);
  });

  it('redirects unauthenticated users to /limit with file_size kind by default', async () => {
    const res = mockResponse(undefined);
    await handleUploadLimitError(mockRequest(), res);
    expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
  });

  it('redirects with card_count kind when error message matches', async () => {
    const res = mockResponse(undefined);
    await handleUploadLimitError(
      mockRequest(),
      res,
      new Error('You can only add 100 cards')
    );
    expect(res.redirect).toHaveBeenCalledWith('/limit?kind=card_count');
  });

  it('redirects authenticated users with no Stripe subscription to /limit?kind=file_size', async () => {
    (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
      vi.fn().mockResolvedValue({ id: '1', email: 'user@example.com' });
    mockedFindActive.mockResolvedValue([]);

    const res = mockResponse('owner-1');
    await handleUploadLimitError(
      mockRequest(),
      res,
      new Error('File too large')
    );

    expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
  });

  it('redirects authenticated users with card_count error to /limit?kind=card_count', async () => {
    (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
      vi.fn().mockResolvedValue({ id: '1', email: 'user@example.com' });
    mockedFindActive.mockResolvedValue([]);

    const res = mockResponse('owner-1');
    await handleUploadLimitError(
      mockRequest(),
      res,
      new Error('You can only add 100 cards')
    );

    expect(res.redirect).toHaveBeenCalledWith('/limit?kind=card_count');
  });

  it('syncs subscription and redirects to upload when active Stripe sub exists but is missing from DB', async () => {
    (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
      vi.fn().mockResolvedValue({ id: '1', email: 'user@example.com' });
    const fakeSub = {
      id: 'sub_123',
      customer: 'cus_123',
      status: 'active',
    } as any;
    mockedFindActive.mockResolvedValue([fakeSub]);
    mockedStripe.customers.retrieve.mockResolvedValue({
      id: 'cus_123',
      email: 'user@example.com',
    });

    const res = mockResponse('owner-1');
    await handleUploadLimitError(mockRequest(), res);

    expect(mockedUpdateStoreSubscription).toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith('/upload');
  });

  it('falls back to /limit?kind=file_size when Stripe call throws', async () => {
    (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
      vi.fn().mockResolvedValue({ id: '1', email: 'user@example.com' });
    mockedFindActive.mockRejectedValue(new Error('Stripe unavailable'));

    const res = mockResponse('owner-1');
    await handleUploadLimitError(mockRequest(), res);

    expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
  });

  it('still shows the limit wall when the user lookup throws', async () => {
    (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
      vi.fn().mockRejectedValue(new Error('connection terminated'));

    const res = mockResponse('owner-1');
    await expect(
      handleUploadLimitError(mockRequest(), res, new Error('File too large'))
    ).resolves.toBeUndefined();

    expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
    expect(mockedFindActive).not.toHaveBeenCalled();
  });

  describe('when the response itself fails', () => {
    let consoleError: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      consoleError.mockRestore();
    });

    function throwingResponse(owner?: string) {
      const res = mockResponse(owner);
      (res.redirect as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('Cannot set headers after they are sent');
      });
      return res;
    }

    it('sends one redirect and resolves when the /limit redirect throws', async () => {
      const res = throwingResponse(undefined);

      await expect(
        handleUploadLimitError(mockRequest(), res)
      ).resolves.toBeUndefined();

      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
    });

    it('does not fall back to /limit when the /upload redirect after a sync throws', async () => {
      (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
        vi.fn().mockResolvedValue({ id: '1', email: 'user@example.com' });
      mockedFindActive.mockResolvedValue([
        activeSubscription('sub_123', 'cus_123'),
      ]);
      mockedStripe.customers.retrieve.mockResolvedValue({ id: 'cus_123' });
      const res = throwingResponse('owner-1');

      await expect(
        handleUploadLimitError(mockRequest(), res)
      ).resolves.toBeUndefined();

      expect(mockedUpdateStoreSubscription).toHaveBeenCalled();
      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledWith('/upload');
    });

    function fallbackResponse() {
      const res = throwingResponse(undefined);
      const send = vi.fn();
      const status = vi.fn().mockReturnValue({ send });
      (res as unknown as { status: unknown }).status = status;
      return { res, status, send };
    }

    it('ends the request once with a generic 500 when the redirect throws before headers are sent', async () => {
      const { res, status, send } = fallbackResponse();

      await expect(
        handleUploadLimitError(mockRequest(), res)
      ).resolves.toBeUndefined();

      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(status).toHaveBeenCalledTimes(1);
      expect(status).toHaveBeenCalledWith(500);
      expect(send).toHaveBeenCalledTimes(1);
      expect(String(send.mock.calls[0][0])).not.toMatch(
        /headers|cannot|error:/i
      );
    });

    it('resolves without rethrowing when the fallback response throws too', async () => {
      const { res, status, send } = fallbackResponse();
      send.mockImplementation(() => {
        throw new Error('socket destroyed for user@example.com');
      });

      await expect(
        handleUploadLimitError(mockRequest(), res)
      ).resolves.toBeUndefined();

      expect(status).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledTimes(1);
      const logged = consoleError.mock.calls.flat().map(String).join('\n');
      expect(logged).not.toContain('user@example.com');
    });

    it('does not add a second response when the redirect threw after sending headers', async () => {
      const { res, status, send } = fallbackResponse();
      (res.redirect as ReturnType<typeof vi.fn>).mockImplementation(() => {
        (res as { headersSent: boolean }).headersSent = true;
        throw new Error('write after end');
      });

      await expect(
        handleUploadLimitError(mockRequest(), res)
      ).resolves.toBeUndefined();

      expect(status).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
    });

    it('sends nothing when the headers are already sent', async () => {
      const res = mockResponse(undefined);
      (res as { headersSent: boolean }).headersSent = true;

      await expect(
        handleUploadLimitError(mockRequest(), res)
      ).resolves.toBeUndefined();

      expect(res.redirect).not.toHaveBeenCalled();
    });

    it('logs only a category, not an email or Stripe id from the message', async () => {
      (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
        vi.fn().mockResolvedValue({ id: '1', email: 'user@example.com' });
      mockedFindActive.mockRejectedValue(
        new Error('No such customer cus_123 for user@example.com')
      );

      await handleUploadLimitError(mockRequest(), mockResponse('owner-1'));

      // JSON.stringify drops an Error's message, so read it out explicitly.
      const logged = consoleError.mock.calls
        .flat()
        .map((arg: unknown) =>
          arg instanceof Error ? `${arg.message}\n${arg.stack}` : String(arg)
        )
        .join('\n');
      expect(consoleError).toHaveBeenCalled();
      expect(logged).not.toContain('user@example.com');
      expect(logged).not.toContain('cus_123');
    });

    function loggedText() {
      return consoleError.mock.calls
        .flat()
        .map((arg: unknown) =>
          arg instanceof Error ? `${arg.message}\n${arg.stack}` : String(arg)
        )
        .join('\n');
    }

    function failLookupWith(error: unknown) {
      (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
        vi.fn().mockRejectedValue(error);
    }

    it('logs the category, not an identifier carried in a custom error name', async () => {
      const error = new Error('lookup failed');
      error.name = 'NoSuchUser sentinel-user-4242@example.com cus_sentinel';
      failLookupWith(error);

      await expect(
        handleUploadLimitError(mockRequest(), mockResponse('owner-1'))
      ).resolves.toBeUndefined();

      expect(consoleError).toHaveBeenCalled();
      expect(loggedText()).not.toContain('sentinel');
      expect(loggedText()).toContain('Subscription check failed: Error');
    });

    it('does not stringify a non-string error name', async () => {
      const toString = vi.fn(() => 'sentinel-from-toString');
      const error = new Error('lookup failed');
      (error as unknown as { name: unknown }).name = { toString };
      failLookupWith(error);

      await expect(
        handleUploadLimitError(mockRequest(), mockResponse('owner-1'))
      ).resolves.toBeUndefined();

      expect(toString).not.toHaveBeenCalled();
      expect(loggedText()).not.toContain('sentinel');
    });

    it('still redirects when the error name is a throwing getter', async () => {
      const error = new Error('lookup failed');
      Object.defineProperty(error, 'name', {
        get() {
          throw new Error('sentinel thrown from name getter');
        },
      });
      failLookupWith(error);
      const res = mockResponse('owner-1');

      await expect(
        handleUploadLimitError(mockRequest(), res)
      ).resolves.toBeUndefined();

      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
      expect(loggedText()).not.toContain('sentinel');
    });

    it('keeps a built-in error type in the log so a failure can still be told apart', async () => {
      failLookupWith(new TypeError('sentinel in a message'));

      await handleUploadLimitError(mockRequest(), mockResponse('owner-1'));

      expect(loggedText()).toContain('Subscription check failed: TypeError');
      expect(loggedText()).not.toContain('sentinel');
    });

    it('logs a thrown non-error value as a fixed category, not its content', async () => {
      failLookupWith('sentinel-string-rejection');

      await handleUploadLimitError(mockRequest(), mockResponse('owner-1'));

      expect(loggedText()).not.toContain('sentinel');
      expect(loggedText()).toContain('Subscription check failed: other');
    });

    it('still redirects when the thrown value is a Proxy whose prototype lookup throws', async () => {
      const hostile = new Proxy(
        {},
        {
          getPrototypeOf() {
            throw new Error('sentinel thrown from proxy trap');
          },
        }
      );
      failLookupWith(hostile);
      const res = mockResponse('owner-1');

      await expect(
        handleUploadLimitError(mockRequest(), res)
      ).resolves.toBeUndefined();

      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
      expect(loggedText()).not.toContain('sentinel');
      expect(loggedText()).toContain('Subscription check failed: other');
    });
  });

  describe('owner paths (unit level, mocked services and a mocked response)', () => {
    let consoleError: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
      consoleError.mockRestore();
    });

    const sub = activeSubscription;

    it('shows the limit wall when the owner has no user row, without a Stripe lookup', async () => {
      (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
        vi.fn().mockResolvedValue(undefined);
      const res = mockResponse('owner-1');

      await handleUploadLimitError(mockRequest(), res);

      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
      expect(mockedFindActive).not.toHaveBeenCalled();
    });

    it('shows the limit wall when the second of two subscriptions fails to sync, after the first was written', async () => {
      (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
        vi.fn().mockResolvedValue({ id: '1', email: 'user@example.com' });
      mockedFindActive.mockResolvedValue([
        sub('sub_1', 'cus_1'),
        sub('sub_2', 'cus_2'),
      ]);
      mockedStripe.customers.retrieve
        .mockResolvedValueOnce({ id: 'cus_1' })
        .mockRejectedValueOnce(new Error('No such customer'));
      const res = mockResponse('owner-1');

      await handleUploadLimitError(mockRequest(), res);

      expect(mockedUpdateStoreSubscription).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
    });

    it('writes the subscription but sends nothing when the headers are already out by the time the sync finishes', async () => {
      (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
        vi.fn().mockResolvedValue({ id: '1', email: 'user@example.com' });
      mockedFindActive.mockResolvedValue([sub('sub_1', 'cus_1')]);
      mockedStripe.customers.retrieve.mockResolvedValue({ id: 'cus_1' });
      const res = mockResponse('owner-1');
      (res as { headersSent: boolean }).headersSent = true;

      await expect(
        handleUploadLimitError(mockRequest(), res)
      ).resolves.toBeUndefined();

      expect(mockedUpdateStoreSubscription).toHaveBeenCalledTimes(1);
      expect(res.redirect).not.toHaveBeenCalled();
    });

    it('shows the limit wall when getDatabase throws synchronously', async () => {
      vi.mocked(getDatabase).mockImplementationOnce(() => {
        throw new Error('pool is closed');
      });
      const res = mockResponse('owner-1');

      await expect(
        handleUploadLimitError(mockRequest(), res)
      ).resolves.toBeUndefined();

      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
      expect(consoleError).toHaveBeenCalledTimes(1);
      const logged = consoleError.mock.calls.flat().map(String).join('\n');
      expect(logged).toContain('Subscription check failed: Error');
      expect(logged).not.toContain('pool');
    });

    const oneActiveSubscription = () => {
      (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
        vi.fn().mockResolvedValue({ id: '1', email: 'user@example.com' });
      mockedFindActive.mockResolvedValue([sub('sub_1', 'cus_1')]);
      mockedStripe.customers.retrieve.mockResolvedValue({ id: 'cus_1' });
    };

    it('shows the limit wall when writing the subscription itself fails', async () => {
      oneActiveSubscription();
      mockedUpdateStoreSubscription.mockRejectedValue(
        new Error('write failed for user@example.com')
      );
      const res = mockResponse('owner-1');

      await expect(
        handleUploadLimitError(mockRequest(), res)
      ).resolves.toBeUndefined();

      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
      const logged = consoleError.mock.calls.flat().map(String).join('\n');
      expect(logged).toContain('Subscription check failed: Error');
      expect(logged).not.toContain('example.com');
    });

    it('shows the limit wall when getStripe throws synchronously', async () => {
      oneActiveSubscription();
      vi.mocked(getStripe).mockImplementation(() => {
        throw new Error('no stripe key');
      });
      const res = mockResponse('owner-1');

      await expect(
        handleUploadLimitError(mockRequest(), res)
      ).resolves.toBeUndefined();

      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
      expect(mockedUpdateStoreSubscription).not.toHaveBeenCalled();
    });

    it('shows the limit wall when the subscription list comes back undefined', async () => {
      (UsersService as MockedClass<typeof UsersService>).prototype.getUserById =
        vi.fn().mockResolvedValue({ id: '1', email: 'user@example.com' });
      mockedFindActive.mockResolvedValue(undefined as never);
      const res = mockResponse('owner-1');

      await expect(
        handleUploadLimitError(mockRequest(), res)
      ).resolves.toBeUndefined();

      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
      expect(mockedUpdateStoreSubscription).not.toHaveBeenCalled();
    });

    it('sends an owner with an active subscription to /upload even for the card cap error', async () => {
      oneActiveSubscription();
      const res = mockResponse('owner-1');

      await handleUploadLimitError(
        mockRequest(),
        res,
        new Error('You can only add 100 cards')
      );

      expect(res.redirect).toHaveBeenCalledTimes(1);
      expect(res.redirect).toHaveBeenCalledWith('/upload');
    });

    it('treats an explicit null error as a file-size limit, as the multer caller passes for a non-Error', async () => {
      const res = mockResponse(undefined);

      await handleUploadLimitError(mockRequest(), res, null);

      expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
    });

    describe('failure stage label', () => {
      const logged = () =>
        consoleError.mock.calls.flat().map(String).join('\n');

      it.each([
        [
          'user_lookup',
          () => {
            (
              UsersService as MockedClass<typeof UsersService>
            ).prototype.getUserById = vi
              .fn()
              .mockRejectedValue(new Error('x user@example.com'));
          },
        ],
        [
          'subscription_lookup',
          () => {
            (
              UsersService as MockedClass<typeof UsersService>
            ).prototype.getUserById = vi
              .fn()
              .mockResolvedValue({ id: '1', email: 'user@example.com' });
            mockedFindActive.mockRejectedValue(new Error('x cus_1'));
          },
        ],
        [
          'customer_lookup',
          () => {
            oneActiveSubscription();
            mockedStripe.customers.retrieve.mockRejectedValue(
              new Error('x cus_1')
            );
          },
        ],
        [
          'subscription_write',
          () => {
            oneActiveSubscription();
            mockedUpdateStoreSubscription.mockRejectedValue(
              new Error('x user@example.com')
            );
          },
        ],
        [
          'setup',
          () => {
            vi.mocked(getDatabase).mockImplementationOnce(() => {
              throw new Error('x pool');
            });
          },
        ],
        [
          'stripe_client',
          () => {
            oneActiveSubscription();
            vi.mocked(getStripe).mockImplementation(() => {
              throw new Error('x key');
            });
          },
        ],
      ])(
        'names the %s stage, with no detail from the error',
        async (stage, arrange) => {
          arrange();
          const res = mockResponse('owner-1');

          await handleUploadLimitError(mockRequest(), res);

          expect(res.redirect).toHaveBeenCalledTimes(1);
          expect(res.redirect).toHaveBeenCalledWith('/limit?kind=file_size');
          expect(logged()).toContain(
            `Subscription check failed: Error (stage=${stage})`
          );
          expect(logged()).not.toContain('example.com');
          expect(logged()).not.toContain('cus_1');
          expect(logged()).not.toContain('pool');
        }
      );
    });
  });
});
