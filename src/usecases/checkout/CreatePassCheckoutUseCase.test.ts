import { vi } from 'vitest';
import { CreatePassCheckoutUseCase } from './CreatePassCheckoutUseCase';

const mockStripeCreateSession = vi.fn();

const makeStripe = () =>
  ({ checkout: { sessions: { create: mockStripeCreateSession } } }) as never;

beforeEach(() => {
  vi.resetAllMocks();
  delete process.env.APP_URL;
});

describe('CreatePassCheckoutUseCase', () => {
  it('creates a payment-mode session for 24h pass and returns url', async () => {
    mockStripeCreateSession.mockResolvedValue({
      url: 'https://checkout.stripe.com/24h',
    });

    const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price_24h', '24h');
    const result = await uc.execute({
      userEmail: 'user@example.com',
      userId: 7,
    });

    expect(result).toEqual({ url: 'https://checkout.stripe.com/24h' });
    expect(mockStripeCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'payment',
        line_items: [{ price: 'price_24h', quantity: 1 }],
        metadata: {
          user_id: '7',
          pass_kind: '24h',
          pass_buyer_authenticated: '1',
        },
        success_url: expect.stringContaining('/upload?from=pass'),
        cancel_url: expect.stringContaining('/pricing'),
      })
    );
  });

  it('creates a payment-mode session for 7d pass and returns url', async () => {
    mockStripeCreateSession.mockResolvedValue({
      url: 'https://checkout.stripe.com/7d',
    });

    const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price_7d', '7d');
    const result = await uc.execute({
      userEmail: 'user@example.com',
      userId: 8,
    });

    expect(result).toEqual({ url: 'https://checkout.stripe.com/7d' });
    expect(mockStripeCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: {
          user_id: '8',
          pass_kind: '7d',
          pass_buyer_authenticated: '1',
        },
      })
    );
  });

  it('uses customer_email when no stripe customer ID provided', async () => {
    mockStripeCreateSession.mockResolvedValue({
      url: 'https://checkout.stripe.com/test',
    });

    const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price_24h', '24h');
    await uc.execute({ userEmail: 'user@example.com', userId: 1 });

    expect(mockStripeCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        customer_email: 'user@example.com',
        customer: undefined,
      })
    );
  });

  it('uses customer ID when provided and omits customer_email', async () => {
    mockStripeCreateSession.mockResolvedValue({
      url: 'https://checkout.stripe.com/test',
    });

    const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price_24h', '24h');
    await uc.execute({
      userEmail: 'user@example.com',
      userId: 1,
      stripeCustomerId: 'cus_123',
    });

    expect(mockStripeCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: 'cus_123',
        customer_email: undefined,
      })
    );
  });

  it('enables Stripe session recovery on expiry', async () => {
    mockStripeCreateSession.mockResolvedValue({
      url: 'https://checkout.stripe.com/24h',
    });

    const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price_24h', '24h');
    await uc.execute({ userEmail: 'user@example.com', userId: 7 });

    expect(mockStripeCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        after_expiration: { recovery: { enabled: true } },
      })
    );
  });

  it('enables Stripe invoice creation for Fiken bookkeeping', async () => {
    mockStripeCreateSession.mockResolvedValue({
      url: 'https://checkout.stripe.com/24h',
    });

    const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price_24h', '24h');
    await uc.execute({ userEmail: 'user@example.com', userId: 7 });

    expect(mockStripeCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        invoice_creation: { enabled: true },
      })
    );
  });

  it('uses APP_URL env var for success and cancel URLs', async () => {
    process.env.APP_URL = 'https://staging.2anki.net';
    mockStripeCreateSession.mockResolvedValue({
      url: 'https://checkout.stripe.com/test',
    });

    const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price_24h', '24h');
    await uc.execute({ userEmail: 'user@example.com', userId: 1 });

    expect(mockStripeCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        success_url:
          'https://staging.2anki.net/upload?from=pass&session_id={CHECKOUT_SESSION_ID}',
        cancel_url: 'https://staging.2anki.net/pricing',
      })
    );
  });

  describe('pricing A/B variant attribution', () => {
    it('stamps the pricing variant into session metadata when provided', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/v',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({
        userEmail: 'user@example.com',
        userId: 7,
        variant: 'minimal',
      });

      expect(mockStripeCreateSession).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: {
            user_id: '7',
            pass_kind: '24h',
            pricing_variant: 'minimal',
            pass_buyer_authenticated: '1',
          },
        })
      );
    });

    it('omits pricing_variant when no variant is supplied', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/v',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({ userEmail: 'user@example.com', userId: 7 });

      const call = mockStripeCreateSession.mock.calls[0][0];
      expect(call.metadata.pricing_variant).toBeUndefined();
    });

    it('stamps ga_client_id and ga_session_id into metadata when provided', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/v',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({
        userEmail: 'user@example.com',
        userId: 7,
        gaClientId: '1234567890.987654321',
        gaSessionId: '1744000000',
      });

      const call = mockStripeCreateSession.mock.calls[0][0];
      expect(call.metadata.ga_client_id).toBe('1234567890.987654321');
      expect(call.metadata.ga_session_id).toBe('1744000000');
    });
  });

  describe('anon_id funnel attribution', () => {
    it('stamps anon_id into metadata when provided for a logged-in pass', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/a',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({
        userEmail: 'user@example.com',
        userId: 7,
        anonId: 'anon-uuid-123',
      });

      expect(mockStripeCreateSession).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: {
            user_id: '7',
            pass_kind: '24h',
            anon_id: 'anon-uuid-123',
            pass_buyer_authenticated: '1',
          },
        })
      );
    });

    it('stamps anon_id into metadata for an anonymous pass', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/anon',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({ anonId: 'anon-uuid-456' });

      expect(mockStripeCreateSession).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: {
            pass_kind: '24h',
            pass_anonymous: '1',
            anon_id: 'anon-uuid-456',
          },
        })
      );
    });

    it.each([
      [true, { anon_id_consent: 'granted' }],
      [false, {}],
    ])(
      'keeps anon_id for the hold binding and stamps the consent marker only when tracking allowed is %s',
      async (anonIdTrackingAllowed, consentMeta) => {
        mockStripeCreateSession.mockResolvedValue({
          url: 'https://checkout.stripe.com/anon',
        });

        const uc = new CreatePassCheckoutUseCase(
          makeStripe(),
          'price_24h',
          '24h'
        );
        await uc.execute({ anonId: 'anon-uuid-456', anonIdTrackingAllowed });

        expect(mockStripeCreateSession).toHaveBeenCalledWith(
          expect.objectContaining({
            metadata: {
              pass_kind: '24h',
              pass_anonymous: '1',
              anon_id: 'anon-uuid-456',
              ...consentMeta,
            },
          })
        );
      }
    );

    it('omits anon_id when no cookie value is supplied', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/a',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({ userEmail: 'user@example.com', userId: 7 });

      const call = mockStripeCreateSession.mock.calls[0][0];
      expect(call.metadata.anon_id).toBeUndefined();
    });
  });

  describe('surface attribution', () => {
    it('stamps surface into metadata when provided', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/s',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({
        userEmail: 'user@example.com',
        userId: 7,
        surface: 'limit-wall',
      });

      expect(mockStripeCreateSession).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: {
            user_id: '7',
            pass_kind: '24h',
            surface: 'limit-wall',
            pass_buyer_authenticated: '1',
          },
        })
      );
    });

    it('omits surface when none is supplied', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/s',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({ userEmail: 'user@example.com', userId: 7 });

      const call = mockStripeCreateSession.mock.calls[0][0];
      expect(call.metadata.surface).toBeUndefined();
    });

    it('stamps the pass-first arm beside the surface and changes nothing else', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/s',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({ surface: 'anonymous-gate', passFirstArm: 'control' });

      const call = mockStripeCreateSession.mock.calls[0][0];
      expect(call.metadata).toEqual({
        pass_kind: '24h',
        pass_anonymous: '1',
        surface: 'anonymous-gate',
        pass_first_arm: 'control',
      });
      expect(call.line_items).toEqual([{ price: 'price_24h', quantity: 1 }]);
    });
  });

  describe('anonymous mode (no userId / no userEmail)', () => {
    it('omits user_id from metadata and sets pass_anonymous=1', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/anon',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({});

      expect(mockStripeCreateSession).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: { pass_kind: '24h', pass_anonymous: '1' },
        })
      );
    });

    it('labels a connector checkout and returns a cancel to the connector plans page', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/test',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({
        connector: { kind: 'limit', arm: 'b', heldUntil: null },
      });

      expect(mockStripeCreateSession).toHaveBeenCalledWith(
        expect.objectContaining({
          cancel_url: 'https://2anki.net/pricing?ref=mcp&k=limit&a=b&r=1',
          metadata: {
            pass_kind: '24h',
            pass_anonymous: '1',
            connector_kind: 'limit',
            connector_arm: 'b',
          },
        })
      );
    });

    it('omits customer_email in anonymous mode so Stripe collects it', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/anon',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({});

      const call = mockStripeCreateSession.mock.calls[0][0];
      expect(call.customer_email).toBeUndefined();
      expect(call.customer).toBeUndefined();
    });

    it('embeds {CHECKOUT_SESSION_ID} template in success_url for anonymous mode', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/anon',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({});

      const call = mockStripeCreateSession.mock.calls[0][0];
      expect(call.success_url).toContain('{CHECKOUT_SESSION_ID}');
      expect(call.success_url).toContain('/upload?pass_session=');
    });

    it('collects an optional account_email custom field so a signed-out buyer can link the pass', async () => {
      mockStripeCreateSession.mockResolvedValue({
        url: 'https://checkout.stripe.com/anon',
      });

      const uc = new CreatePassCheckoutUseCase(
        makeStripe(),
        'price_24h',
        '24h'
      );
      await uc.execute({});

      const call = mockStripeCreateSession.mock.calls[0][0];
      expect(call.custom_fields).toEqual([
        {
          key: 'account_email',
          label: {
            type: 'custom',
            custom: 'Your 2anki account email (optional)',
          },
          type: 'text',
          optional: true,
        },
      ]);
    });
  });

  it('omits the account_email custom field for signed-in sessions', async () => {
    mockStripeCreateSession.mockResolvedValue({
      url: 'https://checkout.stripe.com/test',
    });

    const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price_24h', '24h');
    await uc.execute({ userEmail: 'user@example.com', userId: 42 });

    const call = mockStripeCreateSession.mock.calls[0][0];
    expect(call.custom_fields).toBeUndefined();
  });
});

describe('CreatePassCheckoutUseCase ad-click attribution', () => {
  it('stamps the ad click fields into session metadata', async () => {
    mockStripeCreateSession.mockResolvedValue({ url: 'https://s' });
    const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price_24h', '24h');
    await uc.execute({
      userId: 7,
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
          pass_kind: '24h',
          gclid: 'Cj0abc',
          utm_source: 'google',
          utm_campaign: 'notion',
          landing: '/notion-to-anki/',
        }),
      })
    );
  });

  it('returns a cancelled connector checkout to the connector plans page and labels the session', async () => {
    process.env.APP_URL = 'https://staging.2anki.net';
    mockStripeCreateSession.mockResolvedValue({
      url: 'https://checkout.stripe.com/test',
    });

    const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price_24h', '24h');
    await uc.execute({
      userEmail: 'user@example.com',
      userId: 42,
      variant: 'mcp-day-first',
      connector: { kind: 'held', arm: 'b', heldUntil: '2026-11-09' },
    });

    expect(mockStripeCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        cancel_url:
          'https://staging.2anki.net/pricing?ref=mcp&k=held&a=b&held_until=2026-11-09&r=1',
        metadata: {
          user_id: '42',
          pass_kind: '24h',
          pricing_variant: 'mcp-day-first',
          connector_kind: 'held',
          connector_arm: 'b',
          pass_buyer_authenticated: '1',
        },
      })
    );
  });

  it('keeps the bare plans page as the cancel URL for every other checkout', async () => {
    mockStripeCreateSession.mockResolvedValue({
      url: 'https://checkout.stripe.com/test',
    });

    const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price_24h', '24h');
    await uc.execute({
      userEmail: 'user@example.com',
      userId: 42,
      variant: 'semester-first',
    });

    const params = mockStripeCreateSession.mock.calls[0][0];
    expect(params.cancel_url).toBe('https://2anki.net/pricing');
    expect(params.metadata).not.toHaveProperty('connector_kind');
    expect(params.metadata).not.toHaveProperty('connector_arm');
  });
});

describe('CreatePassCheckoutUseCase signed-in buyer marker', () => {
  const STRIPE_MAX_METADATA_KEYS = 50;
  const STRIPE_MAX_KEY_LENGTH = 40;
  const STRIPE_MAX_VALUE_LENGTH = 500;

  const sessionMetadata = () =>
    mockStripeCreateSession.mock.calls[0][0].metadata as Record<string, string>;

  beforeEach(() => {
    mockStripeCreateSession.mockResolvedValue({ url: 'https://s' });
  });

  it.each(['24h', '7d', '120d'] as const)(
    'marks a %s pass bought by a signed-in account',
    async (kind) => {
      const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price', kind);

      await uc.execute({ userEmail: 'user@example.com', userId: 7 });

      expect(sessionMetadata()).toEqual({
        user_id: '7',
        pass_kind: kind,
        pass_buyer_authenticated: '1',
      });
    }
  );

  it.each(['24h', '7d', '120d'] as const)(
    'leaves a %s pass bought from a connector claim unmarked',
    async (kind) => {
      const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price', kind);

      await uc.execute({ userId: 42, claimToken: '42.1999999999.claim' });

      expect(sessionMetadata()).toEqual({ user_id: '42', pass_kind: kind });
    }
  );

  it.each(['24h', '7d', '120d'] as const)(
    'leaves an anonymous %s pass unmarked',
    async (kind) => {
      const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price', kind);

      await uc.execute({});

      expect(sessionMetadata()).toEqual({
        pass_kind: kind,
        pass_anonymous: '1',
      });
    }
  );

  it('keeps every ad click field beside the marker within Stripe metadata limits', async () => {
    const adClick = {
      gclid: 'g'.repeat(200),
      gbraid: 'b'.repeat(200),
      wbraid: 'w'.repeat(200),
      utm_source: 's'.repeat(100),
      utm_medium: 'm'.repeat(100),
      utm_campaign: 'c'.repeat(100),
      utm_term: 't'.repeat(100),
      utm_content: 'o'.repeat(100),
      landing: `/${'l'.repeat(198)}/`,
    };
    const uc = new CreatePassCheckoutUseCase(makeStripe(), 'price', '120d');

    await uc.execute({
      userEmail: 'user@example.com',
      userId: 9999999999,
      variant: 'semester-first',
      anonId: '123e4567-e89b-12d3-a456-426614174000',
      anonIdTrackingAllowed: true,
      surface: 'x'.repeat(40),
      gaClientId: '1234567890.1234567890',
      gaSessionId: '12345678901234567890',
      passFirstArm: 'pass_first',
      connector: { kind: 'partial', arm: 'b', heldUntil: null },
      adClick,
    });

    const metadata = sessionMetadata();
    expect(metadata).toMatchObject(adClick);
    expect(metadata.pass_buyer_authenticated).toBe('1');
    expect(Object.keys(metadata)).toHaveLength(21);
    expect(Object.keys(metadata).length).toBeLessThanOrEqual(
      STRIPE_MAX_METADATA_KEYS
    );
    for (const [key, value] of Object.entries(metadata)) {
      expect(key.length).toBeLessThanOrEqual(STRIPE_MAX_KEY_LENGTH);
      expect(value.length).toBeLessThanOrEqual(STRIPE_MAX_VALUE_LENGTH);
    }
  });
});
