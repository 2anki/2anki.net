import { vi } from 'vitest';
const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

vi.mock('fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('fs')>()),
}));

import * as fs from 'fs';
import {
  EmailService,
  getDefaultEmailService,
  IEmailService,
  UnimplementedEmailService,
} from './EmailService';
import {
  EMAIL_CATEGORIES,
  NOTION_RECONNECT_TEMPLATE,
  CONTACT_CONFIRMATION_TEMPLATE,
} from './constants';

describe('EmailService.sendNotionReconnectEmail', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SENDGRID_API_KEY = 'test-key';
    process.env.DOMAIN = 'https://2anki.net';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function lastMessage() {
    const calls = send.mock.calls;
    return calls[calls.length - 1][0] as {
      to: string;
      subject: string;
      html: string;
      text: string;
    };
  }

  it('loads the notion-reconnect template without error', () => {
    expect(NOTION_RECONNECT_TEMPLATE).toContain('Reconnect Notion');
    expect(NOTION_RECONNECT_TEMPLATE).toContain('{{ctaUrl}}');
    expect(NOTION_RECONNECT_TEMPLATE).toContain('>2anki</td>');
  });

  it('sends with the correct subject and recipient', async () => {
    const service = getDefaultEmailService();

    await service.sendNotionReconnectEmail('user@example.com');

    const msg = lastMessage();
    expect(msg.to).toBe('user@example.com');
    expect(msg.subject).toBe('Your Notion connection expired');
  });

  it('replaces {{ctaUrl}} with the Notion reconnect URL', async () => {
    const service = getDefaultEmailService();

    await service.sendNotionReconnectEmail('user@example.com');

    const msg = lastMessage();
    expect(msg.html).toContain('https://2anki.net/notion');
    expect(msg.html).not.toContain('{{ctaUrl}}');
  });

  it('includes the expected body copy', async () => {
    const service = getDefaultEmailService();

    await service.sendNotionReconnectEmail('user@example.com');

    const msg = lastMessage();
    expect(msg.html).toContain('2anki lost access to your Notion workspace');
    expect(msg.html).toContain('Reconnect Notion');
    expect(msg.html).toContain('The 2anki Team');
    expect(msg.html).not.toContain('unsubscribe');
  });
});

describe('EmailService.sendAbandonedCheckoutRecoveryEmail', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SENDGRID_API_KEY = 'test-key';
    process.env.DOMAIN = 'https://2anki.net';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function lastMessage() {
    const calls = send.mock.calls;
    return calls[calls.length - 1][0] as {
      to: string;
      subject: string;
      html: string;
      text: string;
    };
  }

  it('links the CTA to the checkout resume endpoint with the token', async () => {
    const service = getDefaultEmailService();

    await service.sendAbandonedCheckoutRecoveryEmail(
      'buyer@example.com',
      'tok-abc-123'
    );

    const msg = lastMessage();
    expect(msg.html).toContain(
      'https://2anki.net/checkout/resume?token=tok-abc-123'
    );
    expect(msg.html).not.toContain('{{link}}');
  });

  it('keeps the unsubscribe link', async () => {
    const service = getDefaultEmailService();

    await service.sendAbandonedCheckoutRecoveryEmail(
      'buyer@example.com',
      'tok-abc-123'
    );

    const msg = lastMessage();
    expect(msg.html).toContain('https://2anki.net/unsubscribe?uid=tok-abc-123');
    expect(msg.html).not.toContain('{{unsubscribeUrl}}');
  });
});

describe('EmailService conversion emails name the deck and count', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SENDGRID_API_KEY = 'test-key';
    process.env.DOMAIN = 'https://2anki.net';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function lastMessage() {
    const calls = send.mock.calls;
    return calls[calls.length - 1][0] as {
      to: string;
      subject: string;
      html: string;
      text: string;
    };
  }

  it('renders the deck name and card count in the attachment email', async () => {
    const service = getDefaultEmailService();

    await service.sendConversionEmail(
      'learner@example.com',
      'Organic Chemistry Ch. 4',
      Buffer.from('apkg'),
      34
    );

    const msg = lastMessage();
    expect(msg.html).toContain('Organic Chemistry Ch. 4');
    expect(msg.html).toContain('34 cards');
    expect(msg.html).not.toContain('{{deckName}}');
    expect(msg.html).not.toContain('{{cardCountSuffix}}');
    expect(msg.text).toBe(
      'Your deck is ready: Organic Chemistry Ch. 4, 34 cards. It is attached to this email.'
    );
  });

  it('renders the deck name, card count, and link in the link email', async () => {
    const service = getDefaultEmailService();

    await service.sendConversionLinkEmail(
      'learner@example.com',
      'Biochemistry',
      'https://2anki.net/api/download/u/key-1',
      1
    );

    const msg = lastMessage();
    expect(msg.html).toContain('Biochemistry');
    expect(msg.html).toContain('1 card');
    expect(msg.html).toContain('https://2anki.net/api/download/u/key-1');
    expect(msg.html).not.toContain('{{link}}');
    expect(msg.text).toContain('Your deck is ready: Biochemistry, 1 card');
  });

  it.each(['attachment', 'link'] as const)(
    'keeps dollar signs in the deck name literal in the %s email subject',
    async (kind) => {
      const service = getDefaultEmailService();
      const deckName = "Costs $& and $' in 2026";

      if (kind === 'attachment') {
        await service.sendConversionEmail(
          'learner@example.com',
          deckName,
          Buffer.from('apkg'),
          3
        );
      } else {
        await service.sendConversionLinkEmail(
          'learner@example.com',
          deckName,
          'https://2anki.net/api/download/u/key-1',
          3
        );
      }

      expect(lastMessage().subject).toContain(deckName);
    }
  );

  it('omits the count clause when card count is absent', async () => {
    const service = getDefaultEmailService();

    await service.sendConversionEmail(
      'learner@example.com',
      'History Notes',
      Buffer.from('apkg')
    );

    const msg = lastMessage();
    expect(msg.html).toContain('History Notes');
    expect(msg.html).not.toContain('{{cardCountSuffix}}');
    expect(msg.html).not.toContain('undefined');
    expect(msg.html).not.toContain('History Notes,');
    expect(msg.text).toBe(
      'Your deck is ready: History Notes. It is attached to this email.'
    );
  });

  it('falls back to Untitled deck for an empty name', async () => {
    const service = getDefaultEmailService();

    await service.sendConversionEmail(
      'learner@example.com',
      '   ',
      Buffer.from('apkg'),
      12
    );

    const msg = lastMessage();
    expect(msg.html).toContain('Untitled deck');
    expect(msg.text).toBe(
      'Your deck is ready: Untitled deck, 12 cards. It is attached to this email.'
    );
  });

  it('escapes HTML in the deck name', async () => {
    const service = getDefaultEmailService();

    await service.sendConversionEmail(
      'learner@example.com',
      '<script>alert(1)</script>',
      Buffer.from('apkg'),
      3
    );

    const msg = lastMessage();
    expect(msg.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(msg.html).not.toContain('<script>alert(1)</script>');
  });

  it('groups large card counts with a thin space', async () => {
    const service = getDefaultEmailService();

    await service.sendConversionEmail(
      'learner@example.com',
      'Big Deck',
      Buffer.from('apkg'),
      12450
    );

    const msg = lastMessage();
    expect(msg.html).toContain('12 450 cards');
  });
});

describe('EmailService support notifications cc the owner', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SENDGRID_API_KEY = 'test-key';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function lastMessage() {
    const calls = send.mock.calls;
    return calls[calls.length - 1][0] as {
      to: string;
      cc?: string;
      replyTo?: string;
    };
  }

  it('ccs the owner on contact form submissions', async () => {
    const service = getDefaultEmailService();

    await service.sendContactEmail('Ada', 'user@example.com', 'Hello', []);

    const msg = lastMessage();
    expect(msg.to).toBe('support@2anki.net');
    expect(msg.cc).toBe('alexander@alemayhu.com');
  });

  it('ccs the owner on parser canary alerts', async () => {
    const service = getDefaultEmailService();

    await service.sendParserCanaryAlert(
      'support@2anki.net',
      'fixture count mismatch'
    );

    const msg = lastMessage();
    expect(msg.to).toBe('support@2anki.net');
    expect(msg.cc).toBe('alexander@alemayhu.com');
  });
});

describe('EmailService.sendContactConfirmationEmail', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SENDGRID_API_KEY = 'test-key';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function lastMessage() {
    const calls = send.mock.calls;
    return calls[calls.length - 1][0] as {
      to: string;
      subject: string;
      html: string;
      replyTo: string;
    };
  }

  it('loads the contact-confirmation template with the required blocks', () => {
    expect(CONTACT_CONFIRMATION_TEMPLATE).toContain('>2anki</td>');
    expect(CONTACT_CONFIRMATION_TEMPLATE).toContain('prefers-color-scheme');
    expect(CONTACT_CONFIRMATION_TEMPLATE).toContain('The 2anki Team');
    expect(CONTACT_CONFIRMATION_TEMPLATE).toContain(
      'Turn what you study into Anki flashcards'
    );
    expect(CONTACT_CONFIRMATION_TEMPLATE).not.toContain('unsubscribe');
    expect(CONTACT_CONFIRMATION_TEMPLATE).not.toContain('{{');
  });

  it('sends to the submitter with replies routed to support', async () => {
    const service = getDefaultEmailService();

    await service.sendContactConfirmationEmail('user@example.com');

    const msg = lastMessage();
    expect(msg.to).toBe('user@example.com');
    expect(msg.subject).toBe('We got your message');
    expect(msg.replyTo).toBe('support@2anki.net');
    expect(msg.html).toContain('Your message reached us');
  });
});

describe('EmailService.sendConversionLinkEmail delivery contract', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SENDGRID_API_KEY = 'test-key';
    process.env.DOMAIN = 'https://2anki.net';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('returns an awaitable promise whose resolution follows delivery', async () => {
    const service = getDefaultEmailService();

    const returned = service.sendConversionLinkEmail(
      'learner@example.com',
      'Anatomy',
      'https://2anki.net/api/download/u/key-9',
      2
    );

    expect(returned).toBeInstanceOf(Promise);
    await returned;
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('logs an ops alert without a SendGrid key instead of sending it, leaving the body out', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    await new UnimplementedEmailService().sendOpsAlertEmail(
      'stripe-access',
      'ops@example.com',
      'Stripe access denied',
      'secret-free body text'
    );

    expect(send).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(
      'sendOpsAlertEmail not handled',
      'stripe-access',
      'ops@example.com',
      'Stripe access denied'
    );
    expect(JSON.stringify(info.mock.calls)).not.toContain('secret-free body');
    info.mockRestore();
  });

  it('lets the unimplemented service be awaited without delivering', async () => {
    const service = new UnimplementedEmailService();

    const returned = service.sendConversionLinkEmail(
      'learner@example.com',
      'Anatomy',
      'https://2anki.net/api/download/u/key-9',
      2
    );

    await returned;
    expect(send).not.toHaveBeenCalled();
  });
});

describe('UnimplementedEmailService logs', () => {
  const SECRET = 'secret-token-5f1e';
  const LINK = `https://2anki.net/api/download/u/${SECRET}`;
  const service = new UnimplementedEmailService();
  const deletesOn = new Date('2026-12-01T00:00:00Z');

  it.each([
    [
      'sendConversionLinkEmail',
      () => service.sendConversionLinkEmail('a@example.com', 'Deck', LINK, 2),
    ],
    [
      'sendReEngagementEmail',
      () => service.sendReEngagementEmail('a@example.com', 'Al', SECRET),
    ],
    [
      'sendInactivityWarningEmail',
      () =>
        service.sendInactivityWarningEmail('a@example.com', SECRET, deletesOn),
    ],
    [
      'sendAbandonedCheckoutRecoveryEmail',
      () => service.sendAbandonedCheckoutRecoveryEmail('a@example.com', SECRET),
    ],
    [
      'sendPassEndingEmail',
      () => service.sendPassEndingEmail('a@example.com', SECRET, 'Week pass'),
    ],
    [
      'sendSemesterPassEndingEmail',
      () =>
        service.sendSemesterPassEndingEmail('a@example.com', SECRET, deletesOn),
    ],
    [
      'sendSemesterRenewalEmail',
      () =>
        service.sendSemesterRenewalEmail('a@example.com', SECRET, deletesOn),
    ],
    [
      'sendMagicLinkEmail',
      () => service.sendMagicLinkEmail('a@example.com', SECRET, 'login'),
    ],
  ])('%s logs no token or link', async (method, call) => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    await call();

    expect(info).toHaveBeenCalledWith(`${method} not handled`);
    expect(JSON.stringify(info.mock.calls)).not.toContain(SECRET);
    info.mockRestore();
  });
});

describe('EmailService.isRecipientSuppressed', () => {
  it('answers what the suppression lookup says', async () => {
    const service = new EmailService(
      'key',
      'from@example.com',
      async () => true
    );

    await expect(
      service.isRecipientSuppressed('blocked@example.com')
    ).resolves.toBe(true);
  });

  it('answers not suppressed when the lookup fails, as a send does', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = new EmailService('key', 'from@example.com', async () =>
      Promise.reject(new Error('db down'))
    );

    await expect(
      service.isRecipientSuppressed('blocked@example.com')
    ).resolves.toBe(false);
    error.mockRestore();
  });

  it('answers not suppressed without a mail transport', async () => {
    await expect(
      new UnimplementedEmailService().isRecipientSuppressed('a@example.com')
    ).resolves.toBe(false);
  });
});

describe('EMAIL_CATEGORIES slugs', () => {
  it('defines a unique non-empty kebab-case slug for every category', () => {
    const slugs = Object.values(EMAIL_CATEGORIES);
    expect(slugs.length).toBeGreaterThan(0);
    for (const slug of slugs) {
      expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
    expect(new Set(slugs).size).toBe(slugs.length);
  });
});

describe('EmailService tags every outgoing send with a template category', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SENDGRID_API_KEY = 'test-key';
    process.env.DOMAIN = 'https://2anki.net';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function lastCategories(): string[] | undefined {
    const calls = send.mock.calls;
    if (calls.length === 0) {
      return undefined;
    }
    return (calls[calls.length - 1][0] as { categories?: string[] }).categories;
  }

  const cases: {
    category: string;
    run: (s: IEmailService) => Promise<unknown>;
  }[] = [
    {
      category: EMAIL_CATEGORIES.deckReady,
      run: async (s) => {
        await s.sendConversionEmail(
          'user@example.com',
          'Deck',
          Buffer.from('apkg'),
          3
        );
      },
    },
    {
      category: EMAIL_CATEGORIES.deckReadyLink,
      run: (s) =>
        s.sendConversionLinkEmail(
          'user@example.com',
          'Deck',
          'https://2anki.net/api/download/u/key-1',
          3
        ),
    },
    {
      category: EMAIL_CATEGORIES.contactForm,
      run: async (s) => {
        await s.sendContactEmail('Ada', 'user@example.com', 'Hi', []);
      },
    },
    {
      category: EMAIL_CATEGORIES.magicLinkLogin,
      run: async (s) => {
        await s.sendMagicLinkEmail('user@example.com', 'tok', 'login');
      },
    },
    {
      category: EMAIL_CATEGORIES.magicLinkPasswordReset,
      run: async (s) => {
        await s.sendMagicLinkEmail('user@example.com', 'tok', 'password_reset');
      },
    },
    {
      category: EMAIL_CATEGORIES.reEngagement,
      run: (s) => s.sendReEngagementEmail('user@example.com', 'Ada', 'tok'),
    },
    {
      category: EMAIL_CATEGORIES.inactivityWarning,
      run: (s) =>
        s.sendInactivityWarningEmail(
          'user@example.com',
          'tok',
          new Date('2026-12-27T10:00:00Z')
        ),
    },
    {
      category: EMAIL_CATEGORIES.abandonedCheckoutRecovery,
      run: (s) =>
        s.sendAbandonedCheckoutRecoveryEmail('user@example.com', 'tok'),
    },
    {
      category: EMAIL_CATEGORIES.passEnding,
      run: (s) => s.sendPassEndingEmail('user@example.com', 'tok', 'Week Pass'),
    },
    {
      category: EMAIL_CATEGORIES.passEnding,
      run: (s) =>
        s.sendSemesterPassEndingEmail(
          'user@example.com',
          'tok',
          new Date('2027-01-24T15:00:00.000Z')
        ),
    },
    {
      category: EMAIL_CATEGORIES.semesterRenewal,
      run: (s) =>
        s.sendSemesterRenewalEmail(
          'user@example.com',
          'tok',
          new Date('2027-01-24T15:00:00.000Z')
        ),
    },
    {
      category: EMAIL_CATEGORIES.subscriptionClaim,
      run: (s) =>
        s.sendSubscriptionClaimConfirmation(
          'user@example.com',
          'https://2anki.net/claim'
        ),
    },
    {
      category: EMAIL_CATEGORIES.contactConfirmation,
      run: (s) => s.sendContactConfirmationEmail('user@example.com'),
    },
    {
      category: EMAIL_CATEGORIES.passClaim,
      run: (s) =>
        s.sendPassClaimConfirmation(
          'user@example.com',
          'https://2anki.net/claim',
          'weekly pass'
        ),
    },
    {
      category: EMAIL_CATEGORIES.anonymousPassClaim,
      run: (s) =>
        s.sendAnonymousPassClaimEmail(
          'user@example.com',
          'https://2anki.net/claim',
          'weekly pass'
        ),
    },
    {
      category: EMAIL_CATEGORIES.subscriptionScheduledCancellation,
      run: (s) =>
        s.sendSubscriptionScheduledCancellationEmail(
          'user@example.com',
          'Ada',
          new Date('2026-10-01')
        ),
    },
    {
      category: EMAIL_CATEGORIES.subscriptionResumingSoon,
      run: (s) =>
        s.sendSubscriptionResumingSoonEmail(
          'user@example.com',
          new Date('2026-10-01'),
          { amount: '$7.99', interval: 'month' }
        ),
    },
    {
      category: EMAIL_CATEGORIES.parserCanary,
      run: (s) => s.sendParserCanaryAlert('support@2anki.net', 'mismatch'),
    },
    {
      category: EMAIL_CATEGORIES.notionReconnect,
      run: (s) => s.sendNotionReconnectEmail('user@example.com'),
    },
    {
      category: EMAIL_CATEGORIES.subscriptionRecovery,
      run: (s) =>
        s.sendSubscriptionRecoveryEmail('user@example.com', 'paid@example.com'),
    },
    {
      category: EMAIL_CATEGORIES.confirmEmailNotice,
      run: async (s) => {
        await s.sendConfirmEmailNotice('user@example.com');
      },
    },
    {
      category: EMAIL_CATEGORIES.confirmEmailFollowUp,
      run: async (s) => {
        await s.sendConfirmEmailFollowUp('user@example.com', 'sign-in-token');
      },
    },
  ];

  it('tags an AI spend alert with its own category', async () => {
    await getDefaultEmailService().sendAiSpendAlertEmail(
      'ops@example.com',
      'Spend alert',
      'body'
    );

    expect(lastCategories()).toEqual([EMAIL_CATEGORIES.aiSpendAlert]);
  });

  it.each([
    'metric-tripwire',
    'conversion-stall',
    'conversion-long-task',
    'stripe-access',
    'weekly-ops',
  ] as const)('tags a %s alert as an ops alert of that kind', async (kind) => {
    await getDefaultEmailService().sendOpsAlertEmail(
      kind,
      'ops@example.com',
      'Alert',
      'body'
    );

    expect(lastCategories()).toEqual([EMAIL_CATEGORIES.opsAlert, kind]);
  });

  it('sends an ops alert with the same fields the AI spend alert used', async () => {
    const service = getDefaultEmailService();
    const lastMessage = () => {
      const calls = send.mock.calls;
      const { categories: _categories, ...fields } = calls[calls.length - 1][0];
      return fields;
    };

    await service.sendAiSpendAlertEmail('ops@example.com', 'Alert', 'body');
    const aiSpend = lastMessage();
    await service.sendOpsAlertEmail(
      'stripe-access',
      'ops@example.com',
      'Alert',
      'body'
    );

    expect(lastMessage()).toEqual(aiSpend);
    expect(aiSpend).toMatchObject({
      to: 'ops@example.com',
      subject: 'Alert',
      text: 'body',
      replyTo: 'support@2anki.net',
    });
  });

  it('returns undefined categories when no email was sent', () => {
    expect(lastCategories()).toBeUndefined();
  });

  it.each(cases)('tags $category on the send', async ({ category, run }) => {
    const service = getDefaultEmailService();

    await run(service);

    expect(lastCategories()).toEqual([category]);
  });

  it('tags the subscription-cancelled email with its category', async () => {
    vi.spyOn(fs, 'existsSync').mockReturnValue(false);
    vi.spyOn(fs, 'mkdirSync').mockImplementation(() => undefined);
    vi.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined);
    const service = getDefaultEmailService();

    await service.sendSubscriptionCancelledEmail(
      'user@example.com',
      'Ada',
      'sub_test_123'
    );

    expect(lastCategories()).toEqual([EMAIL_CATEGORIES.subscriptionCancelled]);
  });
});
