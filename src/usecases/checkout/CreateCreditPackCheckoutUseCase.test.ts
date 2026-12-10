import { vi } from 'vitest';
import { CreateCreditPackCheckoutUseCase } from './CreateCreditPackCheckoutUseCase';

const mockStripeCreateSession = vi.fn();

const makeStripe = () =>
  ({ checkout: { sessions: { create: mockStripeCreateSession } } }) as never;

beforeEach(() => {
  vi.resetAllMocks();
  delete process.env.APP_URL;
});

describe('CreateCreditPackCheckoutUseCase', () => {
  it('creates a payment-mode session tagged as a credit pack and returns the url', async () => {
    mockStripeCreateSession.mockResolvedValue({
      url: 'https://checkout.stripe.com/pack',
    });

    const uc = new CreateCreditPackCheckoutUseCase(makeStripe(), 'price_pack');
    const result = await uc.execute({
      userId: 7,
      userEmail: 'user@example.com',
      source: 'credits_account',
    });

    expect(result).toEqual({ url: 'https://checkout.stripe.com/pack' });
    expect(mockStripeCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'payment',
        invoice_creation: { enabled: true },
        line_items: [{ price: 'price_pack', quantity: 1 }],
        metadata: expect.objectContaining({
          credit_pack: '1',
          user_id: '7',
          surface: 'credits_account',
        }),
      })
    );
  });

  it.each([
    ['credits_account', '/account'],
    ['credits_conversion', '/upload'],
    ['credits_badge', '/upload'],
    ['credits_chat', '/chat'],
    ['credits_photo', '/photo-to-deck'],
  ] as const)(
    'sends the %s buyer back to %s with the credits flag',
    async (source, path) => {
      process.env.APP_URL = 'https://staging.2anki.net';
      mockStripeCreateSession.mockResolvedValue({ url: 'https://s' });

      const uc = new CreateCreditPackCheckoutUseCase(
        makeStripe(),
        'price_pack'
      );
      await uc.execute({ userId: 1, source });

      expect(mockStripeCreateSession).toHaveBeenCalledWith(
        expect.objectContaining({
          success_url: `https://staging.2anki.net${path}?credits=added&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `https://staging.2anki.net${path}`,
        })
      );
    }
  );

  it('falls back to a safe /upload redirect when the source is missing', async () => {
    process.env.APP_URL = 'https://staging.2anki.net';
    mockStripeCreateSession.mockResolvedValue({ url: 'https://s' });

    const uc = new CreateCreditPackCheckoutUseCase(makeStripe(), 'price_pack');
    await uc.execute({ userId: 1 });

    expect(mockStripeCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        success_url:
          'https://staging.2anki.net/upload?credits=added&session_id={CHECKOUT_SESSION_ID}',
        cancel_url: 'https://staging.2anki.net/upload',
      })
    );
  });

  it('uses customer_email when no stripe customer id is provided', async () => {
    mockStripeCreateSession.mockResolvedValue({ url: 'https://s' });

    const uc = new CreateCreditPackCheckoutUseCase(makeStripe(), 'price_pack');
    await uc.execute({ userId: 1, userEmail: 'user@example.com' });

    expect(mockStripeCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        customer_email: 'user@example.com',
        customer: undefined,
      })
    );
  });

  it('uses the customer id when provided and omits customer_email', async () => {
    mockStripeCreateSession.mockResolvedValue({ url: 'https://s' });

    const uc = new CreateCreditPackCheckoutUseCase(makeStripe(), 'price_pack');
    await uc.execute({
      userId: 1,
      userEmail: 'user@example.com',
      stripeCustomerId: 'cus_123',
    });

    expect(mockStripeCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: 'cus_123',
        customer_email: undefined,
      })
    );
  });

  it('stamps the ga client id for purchase attribution when provided', async () => {
    mockStripeCreateSession.mockResolvedValue({ url: 'https://s' });

    const uc = new CreateCreditPackCheckoutUseCase(makeStripe(), 'price_pack');
    await uc.execute({ userId: 1, gaClientId: 'GA1.2.3' });

    const call = mockStripeCreateSession.mock.calls[0][0];
    expect(call.metadata.ga_client_id).toBe('GA1.2.3');
  });

  it('stamps the ga session id for purchase attribution when provided', async () => {
    mockStripeCreateSession.mockResolvedValue({ url: 'https://s' });

    const uc = new CreateCreditPackCheckoutUseCase(makeStripe(), 'price_pack');
    await uc.execute({ userId: 1, gaSessionId: '1744000000' });

    const call = mockStripeCreateSession.mock.calls[0][0];
    expect(call.metadata.ga_session_id).toBe('1744000000');
  });
});

describe('CreateCreditPackCheckoutUseCase ad-click attribution', () => {
  it('stamps the ad click fields into session metadata', async () => {
    mockStripeCreateSession.mockResolvedValue({ url: 'https://s' });
    const uc = new CreateCreditPackCheckoutUseCase(makeStripe(), 'price_pack');
    await uc.execute({
      userId: 1,
      adClick: {
        gclid: 'Cj0abc',
        utm_source: 'google',
        utm_campaign: 'notion',
        landing: '/notion-to-anki/',
      },
    });
    expect(mockStripeCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          credit_pack: '1',
          gclid: 'Cj0abc',
          utm_source: 'google',
          utm_campaign: 'notion',
          landing: '/notion-to-anki/',
        }),
      })
    );
  });
});
