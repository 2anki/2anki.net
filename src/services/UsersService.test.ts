import { vi, type Mock, type Mocked, type MockInstance } from 'vitest';
import UsersService, {
  InvalidEmailError,
  MagicLinkRateLimitError,
  MagicLinkSuppressedError,
} from './UsersService';
import type UsersRepository from '../data_layer/UsersRepository';
import type { IEmailService } from './EmailService/EmailService';
import { InMemoryMagicTokenRepository } from '../data_layer/MagicTokenRepository';
import { track as trackImport } from './events/track';
import { sendSignUpEvent as sendSignUpEventImport } from './GA4Service';
import { lookupMailHosts as lookupMailHostsImport } from '../lib/User/disposableEmail/lookupMailHosts';
import { resetMagicLinkDeliveriesForTesting } from './magicLinkDeliveries';

vi.mock('../lib/misc/hashToken', () => ({
  default: (s: string) => `hashed:${s}`,
}));
vi.mock('./events/track', () => ({
  track: vi.fn(),
}));
vi.mock('./GA4Service', () => ({
  sendSignUpEvent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../lib/User/disposableEmail/lookupMailHosts', () => ({
  lookupMailHosts: vi.fn().mockResolvedValue([]),
}));

const trackMock = trackImport as unknown as Mock;
const sendSignUpEventMock = sendSignUpEventImport as unknown as Mock;
const lookupMailHostsMock = lookupMailHostsImport as unknown as Mock;

function buildEmailService(
  overrides: Partial<IEmailService> = {}
): Mocked<IEmailService> {
  return {
    sendConversionEmail: vi.fn(),
    sendConversionLinkEmail: vi.fn(),
    sendContactEmail: vi.fn(),
    sendSubscriptionCancelledEmail: vi.fn(),
    sendSubscriptionScheduledCancellationEmail: vi.fn(),
    sendMagicLinkEmail: vi.fn().mockResolvedValue({ suppressed: false }),
    sendReEngagementEmail: vi.fn().mockResolvedValue(undefined),
    sendInactivityWarningEmail: vi.fn().mockResolvedValue(undefined),
    isRecipientSuppressed: vi.fn().mockResolvedValue(false),
    ...overrides,
  } as Mocked<IEmailService>;
}

function buildRegisterRepository() {
  return {
    createUserAndSeedFromTombstone: vi.fn().mockResolvedValue([{ id: 1 }]),
    setDisposableEmail: vi.fn().mockResolvedValue(1),
  } as unknown as UsersRepository & {
    createUserAndSeedFromTombstone: Mock;
    setDisposableEmail: Mock;
  };
}

describe('UsersService.register', () => {
  it('passes the supplied name through to the repository unchanged', async () => {
    const repository = buildRegisterRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.register('Alex', 'hashed', 'Alex@Example.com');

    expect(repository.createUserAndSeedFromTombstone).toHaveBeenCalledWith(
      'Alex',
      'hashed',
      'alex@example.com',
      null,
      null
    );
  });

  it('defaults the name to the local part of the email when no name is supplied', async () => {
    const repository = buildRegisterRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.register('', 'hashed', 'jane.doe@example.com');

    expect(repository.createUserAndSeedFromTombstone).toHaveBeenCalledWith(
      'jane.doe',
      'hashed',
      'jane.doe@example.com',
      null,
      null
    );
  });

  it('uses the email local part when the name is whitespace only', async () => {
    const repository = buildRegisterRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.register('   ', 'hashed', 'student@uni.edu');

    expect(repository.createUserAndSeedFromTombstone).toHaveBeenCalledWith(
      'student',
      'hashed',
      'student@uni.edu',
      null,
      null
    );
  });

  it('forwards a validated signup_origin to the repository', async () => {
    const repository = buildRegisterRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.register(
      'Alex',
      'hashed',
      'al@example.com',
      '/notion-to-anki'
    );

    expect(repository.createUserAndSeedFromTombstone).toHaveBeenCalledWith(
      'Alex',
      'hashed',
      'al@example.com',
      '/notion-to-anki',
      null
    );
  });

  it('fires account_created with method and origin for every creation path', async () => {
    trackMock.mockReset();
    const repository = buildRegisterRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.register('Alex', 'hashed', 'al@example.com', 'google', {
      method: 'google',
      anonymousId: 'anon-xyz-9',
      referrer: 'https://google.com',
    });

    expect(trackMock).toHaveBeenCalledWith('account_created', {
      userId: 1,
      anonymousId: 'anon-xyz-9',
      props: {
        signup_origin: 'google',
        signup_referrer: 'https://google.com',
        method: 'google',
        disposable_address: false,
      },
    });
  });

  it('fires account_created with method unknown when no telemetry is given', async () => {
    trackMock.mockReset();
    const repository = buildRegisterRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.register('Alex', 'hashed', 'al@example.com');

    expect(trackMock).toHaveBeenCalledWith('account_created', {
      userId: 1,
      anonymousId: null,
      props: { method: 'unknown', disposable_address: false },
    });
  });

  describe('throwaway addresses', () => {
    beforeEach(() => {
      trackMock.mockReset();
      lookupMailHostsMock.mockReset().mockResolvedValue([]);
    });

    it('flags an account on a listed domain and still creates it', async () => {
      const repository = buildRegisterRepository();
      const service = new UsersService(repository, buildEmailService());

      await expect(
        service.register('', 'hashed', 'learner@yopmail.com', null, {
          method: 'password',
        })
      ).resolves.toEqual([{ id: 1 }]);

      expect(repository.setDisposableEmail).toHaveBeenCalledWith(1, true);
      expect(trackMock).toHaveBeenCalledWith(
        'account_created',
        expect.objectContaining({
          props: expect.objectContaining({ disposable_address: true }),
        })
      );
    });

    it.each(['password', 'magic_link', 'notion_oauth'] as const)(
      'flags a %s sign-up whose mail host is a throwaway service',
      async (method) => {
        lookupMailHostsMock.mockResolvedValue(['mx.yopmail.com']);
        const repository = buildRegisterRepository();
        const service = new UsersService(repository, buildEmailService());

        await service.register('', 'hashed', 'learner@rotated.example', null, {
          method,
        });

        expect(lookupMailHostsMock).toHaveBeenCalledWith('rotated.example');
        expect(repository.setDisposableEmail).toHaveBeenCalledWith(1, true);
      }
    );

    it.each(['google', 'apple', 'microsoft'] as const)(
      'skips the mail host lookup for a %s sign-up',
      async (method) => {
        lookupMailHostsMock.mockResolvedValue(['mx.yopmail.com']);
        const repository = buildRegisterRepository();
        const service = new UsersService(repository, buildEmailService());

        await service.register('', 'hashed', 'learner@rotated.example', null, {
          method,
        });

        expect(lookupMailHostsMock).not.toHaveBeenCalled();
        expect(repository.setDisposableEmail).not.toHaveBeenCalled();
      }
    );

    it.each(['google', 'apple', 'microsoft'] as const)(
      'still flags a listed domain on a %s sign-up',
      async (method) => {
        const repository = buildRegisterRepository();
        const service = new UsersService(repository, buildEmailService());

        await service.register('', 'hashed', 'learner@yopmail.com', null, {
          method,
        });

        expect(repository.setDisposableEmail).toHaveBeenCalledWith(1, true);
      }
    );

    it.each([
      'relay@privaterelay.appleid.com',
      'alias@duck.com',
      'learner@proton.me',
    ])(
      'leaves the privacy relay or Proton address %s unflagged',
      async (email) => {
        lookupMailHostsMock.mockResolvedValue(['mx.yopmail.com']);
        const repository = buildRegisterRepository();
        const service = new UsersService(repository, buildEmailService());

        await service.register('', 'hashed', email, null, {
          method: 'password',
        });

        expect(repository.setDisposableEmail).not.toHaveBeenCalled();
        expect(trackMock).toHaveBeenCalledWith(
          'account_created',
          expect.objectContaining({
            props: expect.objectContaining({ disposable_address: false }),
          })
        );
      }
    );

    it('creates the account when the mail host lookup fails', async () => {
      lookupMailHostsMock.mockRejectedValue(new Error('ETIMEOUT'));
      const repository = buildRegisterRepository();
      const service = new UsersService(repository, buildEmailService());

      await expect(
        service.register('', 'hashed', 'learner@slow.example', null, {
          method: 'password',
        })
      ).resolves.toEqual([{ id: 1 }]);
      expect(repository.setDisposableEmail).not.toHaveBeenCalled();
    });

    it('creates the account when writing the flag fails', async () => {
      const repository = buildRegisterRepository();
      repository.setDisposableEmail.mockRejectedValue(new Error('db down'));
      const service = new UsersService(repository, buildEmailService());

      await expect(
        service.register('', 'hashed', 'learner@yopmail.com', null, {
          method: 'password',
        })
      ).resolves.toEqual([{ id: 1 }]);
    });
  });

  it('fires a GA4 sign_up event with method, client id and session id when GA measurement is present', async () => {
    sendSignUpEventMock.mockClear();
    const repository = buildRegisterRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.register('Alex', 'hashed', 'al@example.com', 'google', {
      method: 'google',
      gaClientId: '1234567890.987654321',
      gaSessionId: '1744000000',
    });

    expect(sendSignUpEventMock).toHaveBeenCalledWith({
      clientId: '1234567890.987654321',
      sessionId: '1744000000',
      method: 'google',
    });
  });

  it('does not fire a GA4 sign_up event when no GA client id is present', async () => {
    sendSignUpEventMock.mockClear();
    const repository = buildRegisterRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.register('Alex', 'hashed', 'al@example.com', 'password', {
      method: 'password',
      anonymousId: 'anon-1',
    });

    expect(sendSignUpEventMock).not.toHaveBeenCalled();
  });
});

describe('UsersService.markEmailVerified', () => {
  beforeEach(() => trackMock.mockClear());

  const buildConfirmRepository = () =>
    ({
      markEmailVerifiedEndingEarlierAccess: vi.fn().mockResolvedValue(true),
      markEmailVerifiedKeepingPaidAccess: vi.fn().mockResolvedValue(true),
      markEmailVerifiedAfterReset: vi.fn().mockResolvedValue(true),
      markEmailVerifiedBeforeReset: vi.fn().mockResolvedValue(true),
    }) as unknown as UsersRepository & {
      markEmailVerifiedEndingEarlierAccess: Mock;
      markEmailVerifiedKeepingPaidAccess: Mock;
      markEmailVerifiedAfterReset: Mock;
      markEmailVerifiedBeforeReset: Mock;
    };

  it('leaves a paid account confirmation to the new password on a magic-link reset click', async () => {
    const repository = buildConfirmRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.markEmailVerified('42', 'magic_link_reset');

    expect(repository.markEmailVerifiedBeforeReset).toHaveBeenCalledWith('42');
    expect(
      repository.markEmailVerifiedKeepingPaidAccess
    ).not.toHaveBeenCalled();
    expect(trackMock).toHaveBeenCalledWith('email_verified', {
      userId: 42,
      props: { method: 'magic_link_reset' },
    });
  });

  it.each([
    'google',
    'microsoft',
    'apple',
    'email_link',
    'magic_link',
  ] as const)(
    'ends earlier access and the password on a %s proof unless the account has paid access of its own',
    async (method) => {
      const repository = buildConfirmRepository();
      const service = new UsersService(repository, buildEmailService());

      await service.markEmailVerified('42', method);

      expect(
        repository.markEmailVerifiedKeepingPaidAccess
      ).toHaveBeenCalledWith('42');
      expect(
        repository.markEmailVerifiedEndingEarlierAccess
      ).not.toHaveBeenCalled();
      expect(repository.markEmailVerifiedAfterReset).not.toHaveBeenCalled();
      expect(trackMock).toHaveBeenCalledWith('email_verified', {
        userId: 42,
        props: { method },
      });
    }
  );

  it('ends any earlier access and password on a Notion proof', async () => {
    const repository = buildConfirmRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.markEmailVerified('42', 'notion');

    expect(
      repository.markEmailVerifiedEndingEarlierAccess
    ).toHaveBeenCalledWith('42');
    expect(
      repository.markEmailVerifiedKeepingPaidAccess
    ).not.toHaveBeenCalled();
  });

  it('keeps the password a reset just set', async () => {
    const repository = buildConfirmRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.markEmailVerified('42', 'password_reset');

    expect(repository.markEmailVerifiedAfterReset).toHaveBeenCalledWith('42');
    expect(
      repository.markEmailVerifiedEndingEarlierAccess
    ).not.toHaveBeenCalled();
    expect(
      repository.markEmailVerifiedKeepingPaidAccess
    ).not.toHaveBeenCalled();
  });

  it('does not fire the event for a non-numeric user id', async () => {
    const repository = buildConfirmRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.markEmailVerified('not-a-number', 'google');

    expect(trackMock).not.toHaveBeenCalled();
  });
});

function emailTakenError() {
  return Object.assign(
    new Error('duplicate key value violates unique constraint'),
    { code: '23505', constraint: 'users_email_unique' }
  );
}

describe('UsersService.registerVerifiedIdentity', () => {
  beforeEach(() => trackMock.mockClear());

  it('returns the inserted row for a new account', async () => {
    const repository = buildRegisterRepository();
    const service = new UsersService(repository, buildEmailService());

    await expect(
      service.registerVerifiedIdentity('Alex', 'hashed', 'al@example.com')
    ).resolves.toEqual([{ id: 1 }]);
  });

  it('returns no row when a concurrent sign-in already created the account', async () => {
    const repository = buildRegisterRepository();
    repository.createUserAndSeedFromTombstone.mockRejectedValue(
      emailTakenError()
    );
    const service = new UsersService(repository, buildEmailService());

    await expect(
      service.registerVerifiedIdentity('Alex', 'hashed', 'al@example.com')
    ).resolves.toEqual([]);
    expect(trackMock).not.toHaveBeenCalled();
  });

  it('rethrows a unique violation on any other constraint', async () => {
    const repository = buildRegisterRepository();
    repository.createUserAndSeedFromTombstone.mockRejectedValue(
      Object.assign(new Error('duplicate'), {
        code: '23505',
        constraint: 'users_some_other_unique',
      })
    );
    const service = new UsersService(repository, buildEmailService());

    await expect(
      service.registerVerifiedIdentity('Alex', 'hashed', 'al@example.com')
    ).rejects.toMatchObject({ constraint: 'users_some_other_unique' });
  });
});

const NON_EMAIL_VALUES = [
  '+1 555 0100',
  'https://example.com',
  'Jane Doe',
  'janedoe',
  'jane@localhost',
  '',
];

describe('UsersService.register on a value that is not an email', () => {
  it.each(NON_EMAIL_VALUES)(
    'refuses %j with InvalidEmailError and writes no row',
    async (value) => {
      const repository = buildRegisterRepository();
      const service = new UsersService(repository, buildEmailService());

      await expect(
        service.register('Jane', 'hashed', value)
      ).rejects.toBeInstanceOf(InvalidEmailError);
      expect(repository.createUserAndSeedFromTombstone).not.toHaveBeenCalled();
    }
  );

  it('stores a padded address trimmed and lowercased', async () => {
    const repository = buildRegisterRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.register('Jane', 'hashed', '  Jane@Example.com ');

    expect(repository.createUserAndSeedFromTombstone).toHaveBeenCalledWith(
      'Jane',
      'hashed',
      'jane@example.com',
      null,
      null
    );
  });

  it.each(NON_EMAIL_VALUES)(
    'answers a verified-identity signup of %j with no row instead of throwing',
    async (value) => {
      const repository = buildRegisterRepository();
      const service = new UsersService(repository, buildEmailService());

      await expect(
        service.registerVerifiedIdentity('Jane', 'hashed', value, null, {
          method: 'google',
        })
      ).resolves.toEqual([]);
      expect(repository.createUserAndSeedFromTombstone).not.toHaveBeenCalled();
    }
  );
});

describe('UsersService.register on a taken email', () => {
  it('still throws, so the password path never adopts an existing account', async () => {
    const repository = buildRegisterRepository();
    repository.createUserAndSeedFromTombstone.mockRejectedValue(
      emailTakenError()
    );
    const service = new UsersService(repository, buildEmailService());

    await expect(
      service.register('Alex', 'hashed', 'al@example.com')
    ).rejects.toMatchObject({ code: '23505' });
  });
});

describe('UsersService.requestMagicLink', () => {
  it('generates a token and sends an email for a known user', async () => {
    const getByEmail = vi
      .fn()
      .mockResolvedValue({ id: 7, email: 'al@example.com' });
    const repository = { getByEmail } as unknown as UsersRepository;
    const emailService = buildEmailService();
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    const issued = await service.requestMagicLink('al@example.com', 'login');

    expect(emailService.sendMagicLinkEmail).toHaveBeenCalledTimes(1);
    expect(emailService.sendMagicLinkEmail).toHaveBeenCalledWith(
      'al@example.com',
      expect.any(String),
      'login',
      undefined
    );
    const sentToken = (emailService.sendMagicLinkEmail as Mock).mock
      .calls[0][1];
    expect(sentToken).toHaveLength(128);
    expect(issued).toBe(sentToken);
  });

  it('creates an account and sends the link when the email is new (login)', async () => {
    const created = { id: 41, email: 'newcomer@example.com' };
    const getByEmail = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(created);
    const createUserAndSeedFromTombstone = vi
      .fn()
      .mockResolvedValue([{ id: 41 }]);
    const repository = {
      getByEmail,
      createUserAndSeedFromTombstone,
    } as unknown as UsersRepository;
    const emailService = buildEmailService();
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    await service.requestMagicLink('Newcomer@example.com', 'login');

    expect(createUserAndSeedFromTombstone).toHaveBeenCalledWith(
      'newcomer',
      expect.any(String),
      'newcomer@example.com',
      'magic_link',
      null
    );
    const storedPassword = createUserAndSeedFromTombstone.mock.calls[0][1];
    expect(storedPassword).toMatch(/^\$2[aby]\$/);
    expect(emailService.sendMagicLinkEmail).toHaveBeenCalledWith(
      'newcomer@example.com',
      expect.any(String),
      'login',
      undefined
    );
  });

  it('stamps the first-touch origin on a magic-link signup when provided', async () => {
    const created = { id: 42, email: 'viambient@example.com' };
    const getByEmail = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(created);
    const createUserAndSeedFromTombstone = vi
      .fn()
      .mockResolvedValue([{ id: 42 }]);
    const repository = {
      getByEmail,
      createUserAndSeedFromTombstone,
    } as unknown as UsersRepository;
    const service = new UsersService(
      repository,
      buildEmailService(),
      new InMemoryMagicTokenRepository()
    );

    await service.requestMagicLink('viambient@example.com', 'login', '/mcp');

    expect(createUserAndSeedFromTombstone).toHaveBeenCalledWith(
      'viambient',
      expect.any(String),
      'viambient@example.com',
      '/mcp',
      null
    );
  });

  it('does not create an account for a password reset on an unknown email', async () => {
    const getByEmail = vi.fn().mockResolvedValue(null);
    const createUserAndSeedFromTombstone = vi.fn();
    const repository = {
      getByEmail,
      createUserAndSeedFromTombstone,
    } as unknown as UsersRepository;
    const emailService = buildEmailService();
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    const issued = await service.requestMagicLink(
      'nobody@example.com',
      'password_reset'
    );

    expect(issued).toBeUndefined();
    expect(createUserAndSeedFromTombstone).not.toHaveBeenCalled();
    expect(emailService.sendMagicLinkEmail).not.toHaveBeenCalled();
  });

  it.each(['not-an-email', 'a@example.com,b@example.com', 'a<b@example.com'])(
    'sends nothing to a known account looked up by the non-address %j',
    async (typed) => {
      const getByEmail = vi
        .fn()
        .mockResolvedValue({ id: 7, email: 'al@example.com' });
      const repository = { getByEmail } as unknown as UsersRepository;
      const emailService = buildEmailService();
      const service = new UsersService(
        repository,
        emailService,
        new InMemoryMagicTokenRepository()
      );

      const issued = await service.requestMagicLink(typed, 'login');

      expect(issued).toBeUndefined();
      expect(getByEmail).not.toHaveBeenCalled();
      expect(emailService.sendMagicLinkEmail).not.toHaveBeenCalled();
    }
  );

  it('does not create an account for a malformed address', async () => {
    const getByEmail = vi.fn().mockResolvedValue(null);
    const createUserAndSeedFromTombstone = vi.fn();
    const repository = {
      getByEmail,
      createUserAndSeedFromTombstone,
    } as unknown as UsersRepository;
    const emailService = buildEmailService();
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    await service.requestMagicLink('not-an-email', 'login');

    expect(createUserAndSeedFromTombstone).not.toHaveBeenCalled();
    expect(emailService.sendMagicLinkEmail).not.toHaveBeenCalled();
  });

  it('throws MagicLinkSuppressedError when the recipient is suppressed', async () => {
    const getByEmail = vi
      .fn()
      .mockResolvedValue({ id: 9, email: 'blocked@example.com' });
    const repository = { getByEmail } as unknown as UsersRepository;
    const emailService = buildEmailService({
      sendMagicLinkEmail: vi.fn().mockResolvedValue({ suppressed: true }),
    });
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    await expect(
      service.requestMagicLink('blocked@example.com', 'login')
    ).rejects.toThrow(MagicLinkSuppressedError);
  });

  it('throws MagicLinkRateLimitError after 5 requests in an hour', async () => {
    const getByEmail = vi
      .fn()
      .mockResolvedValue({ id: 3, email: 'rate@example.com' });
    const repository = { getByEmail } as unknown as UsersRepository;
    const emailService = buildEmailService();
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    for (let i = 0; i < 5; i++) {
      await service.requestMagicLink('rate@example.com', 'login');
    }

    await expect(
      service.requestMagicLink('rate@example.com', 'login')
    ).rejects.toThrow(MagicLinkRateLimitError);
  });
});

describe('UsersService.startMagicLink', () => {
  beforeEach(() => resetMagicLinkDeliveriesForTesting());
  const knownUser = () =>
    ({
      getByEmail: vi.fn().mockResolvedValue({ id: 7, email: 'al@example.com' }),
    }) as unknown as UsersRepository;

  it('answers with the token before the link is mailed, then mails that token', async () => {
    let finishSend: (value: { suppressed: boolean }) => void = () => {};
    const emailService = buildEmailService({
      sendMagicLinkEmail: vi.fn(
        () =>
          new Promise<{ suppressed: boolean }>((resolve) => {
            finishSend = resolve;
          })
      ),
    });
    const service = new UsersService(
      knownUser(),
      emailService,
      new InMemoryMagicTokenRepository()
    );

    const started = await service.startMagicLink(
      'al@example.com',
      'password_reset'
    );

    expect(started).toEqual({ token: expect.any(String), suppressed: false });
    expect(started.token).toHaveLength(128);
    await vi.waitFor(() =>
      expect(emailService.sendMagicLinkEmail).toHaveBeenCalledWith(
        'al@example.com',
        started.token,
        'password_reset',
        undefined
      )
    );
    finishSend({ suppressed: false });
  });

  it('answers a sign-in to a suppressed address without waiting on the account lookup', async () => {
    const repository = {
      getByEmail: vi.fn(() => new Promise(() => {})),
    } as unknown as UsersRepository;
    const emailService = buildEmailService({
      isRecipientSuppressed: vi.fn().mockResolvedValue(true),
    });
    const service = new UsersService(
      repository,
      emailService,
      new InMemoryMagicTokenRepository()
    );

    const started = await service.startMagicLink('al@example.com', 'login');

    expect(started.suppressed).toBe(true);
    expect(emailService.isRecipientSuppressed).toHaveBeenCalledWith(
      'al@example.com'
    );
  });

  it('never asks about suppression for a reset, so a reset answer says nothing of it', async () => {
    const emailService = buildEmailService({
      isRecipientSuppressed: vi.fn().mockResolvedValue(true),
    });
    const service = new UsersService(
      knownUser(),
      emailService,
      new InMemoryMagicTokenRepository()
    );

    const started = await service.startMagicLink(
      'al@example.com',
      'password_reset'
    );

    expect(started.suppressed).toBe(false);
    expect(emailService.isRecipientSuppressed).not.toHaveBeenCalled();
  });

  it('still mails five links an hour when eight requests overlap', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const emailService = buildEmailService();
    const service = new UsersService(
      knownUser(),
      emailService,
      new InMemoryMagicTokenRepository()
    );
    const finished = () =>
      info.mock.calls.filter(([key]) => key === 'password_reset.magic_link');

    await Promise.all(
      Array.from({ length: 8 }, () =>
        service.startMagicLink('al@example.com', 'password_reset')
      )
    );

    await vi.waitFor(() => expect(finished()).toHaveLength(8));
    expect(emailService.sendMagicLinkEmail).toHaveBeenCalledTimes(5);
    info.mockRestore();
  });

  it('logs a failed delivery by error class only', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const consoleError = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});
    const emailService = buildEmailService({
      sendMagicLinkEmail: vi
        .fn()
        .mockRejectedValue(new TypeError('al@example.com unreachable')),
    });
    const service = new UsersService(
      knownUser(),
      emailService,
      new InMemoryMagicTokenRepository()
    );

    const started = await service.startMagicLink('al@example.com', 'login');

    await vi.waitFor(() =>
      expect(consoleError).toHaveBeenCalledWith('password_reset.magic_link', {
        outcome: 'delivery_failed',
        purpose: 'login',
        error: 'TypeError',
      })
    );
    const logged = JSON.stringify(consoleError.mock.calls);
    expect(logged).not.toContain('al@example.com');
    expect(logged).not.toContain(started.token);
    info.mockRestore();
    consoleError.mockRestore();
  });
});

describe('UsersService.requestMagicLink observability', () => {
  let consoleInfoSpy: MockInstance;

  beforeEach(() => {
    consoleInfoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleInfoSpy.mockRestore();
  });

  it('emits a sent event with hashed user id on the happy path', async () => {
    const getByEmail = vi
      .fn()
      .mockResolvedValue({ id: 7, email: 'al@example.com' });
    const repository = { getByEmail } as unknown as UsersRepository;
    const emailService = buildEmailService();
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    await service.requestMagicLink('al@example.com', 'password_reset');

    expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
    expect(consoleInfoSpy).toHaveBeenCalledWith(
      'password_reset.magic_link',
      expect.objectContaining({
        outcome: 'sent',
        purpose: 'password_reset',
        user_id_hash: expect.any(String),
      })
    );
    const [, payload] = consoleInfoSpy.mock.calls[0];
    expect(payload).not.toHaveProperty('email');
  });

  it('emits a rate_limited event before throwing MagicLinkRateLimitError', async () => {
    const getByEmail = vi
      .fn()
      .mockResolvedValue({ id: 3, email: 'rate@example.com' });
    const repository = { getByEmail } as unknown as UsersRepository;
    const emailService = buildEmailService();
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    for (let i = 0; i < 5; i++) {
      await service.requestMagicLink('rate@example.com', 'password_reset');
    }
    consoleInfoSpy.mockClear();

    await expect(
      service.requestMagicLink('rate@example.com', 'password_reset')
    ).rejects.toThrow(MagicLinkRateLimitError);

    expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
    expect(consoleInfoSpy).toHaveBeenCalledWith(
      'password_reset.magic_link',
      expect.objectContaining({
        outcome: 'rate_limited',
        purpose: 'password_reset',
        user_id_hash: expect.any(String),
      })
    );
  });

  it('emits an unknown_email event when no user matches the email', async () => {
    const getByEmail = vi.fn().mockResolvedValue(null);
    const repository = { getByEmail } as unknown as UsersRepository;
    const emailService = buildEmailService();
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    await service.requestMagicLink('nobody@example.com', 'password_reset');

    expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
    expect(consoleInfoSpy).toHaveBeenCalledWith(
      'password_reset.magic_link',
      expect.objectContaining({
        outcome: 'unknown_email',
        purpose: 'password_reset',
      })
    );
    const [, payload] = consoleInfoSpy.mock.calls[0];
    expect(payload).not.toHaveProperty('email');
    expect(payload).not.toHaveProperty('user_id_hash');
  });

  it('emits a send_failed event with error class name when sgMail throws', async () => {
    const getByEmail = vi
      .fn()
      .mockResolvedValue({ id: 7, email: 'al@example.com' });
    const repository = { getByEmail } as unknown as UsersRepository;
    const sendError = new TypeError('network failure');
    const emailService = buildEmailService({
      sendMagicLinkEmail: vi.fn().mockRejectedValue(sendError),
    });
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    await expect(
      service.requestMagicLink('al@example.com', 'password_reset')
    ).rejects.toThrow(sendError);

    expect(consoleInfoSpy).toHaveBeenCalledTimes(1);
    expect(consoleInfoSpy).toHaveBeenCalledWith(
      'password_reset.magic_link',
      expect.objectContaining({
        outcome: 'send_failed',
        purpose: 'password_reset',
        error: 'TypeError',
      })
    );
    const [, payload] = consoleInfoSpy.mock.calls[0];
    expect(payload).not.toHaveProperty('email');
  });
});

describe('UsersService.verifyMagicToken', () => {
  it('returns userId and purpose for a valid token', async () => {
    const getByEmail = vi
      .fn()
      .mockResolvedValue({ id: 10, email: 'al@example.com' });
    const repository = { getByEmail } as unknown as UsersRepository;
    const emailService = buildEmailService();
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    await service.requestMagicLink('al@example.com', 'login');
    const sentToken = (emailService.sendMagicLinkEmail as Mock).mock
      .calls[0][1];

    const result = await service.verifyMagicToken(sentToken);

    expect(result).toEqual({ userId: 10, purpose: 'login' });
  });

  it('returns null for a non-existent token', async () => {
    const repository = {} as unknown as UsersRepository;
    const emailService = buildEmailService();
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    const result = await service.verifyMagicToken('does-not-exist');

    expect(result).toBeNull();
  });

  it('returns null for a token that has already been used', async () => {
    const getByEmail = vi
      .fn()
      .mockResolvedValue({ id: 10, email: 'al@example.com' });
    const repository = { getByEmail } as unknown as UsersRepository;
    const emailService = buildEmailService();
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    await service.requestMagicLink('al@example.com', 'password_reset');
    const sentToken = (emailService.sendMagicLinkEmail as Mock).mock
      .calls[0][1];
    await service.verifyMagicToken(sentToken);

    const secondAttempt = await service.verifyMagicToken(sentToken);

    expect(secondAttempt).toBeNull();
  });

  it('returns null for an expired token', async () => {
    const getByEmail = vi
      .fn()
      .mockResolvedValue({ id: 10, email: 'al@example.com' });
    const repository = { getByEmail } as unknown as UsersRepository;
    const emailService = buildEmailService();
    const magicTokenRepo = new InMemoryMagicTokenRepository();
    const service = new UsersService(repository, emailService, magicTokenRepo);

    await service.requestMagicLink('al@example.com', 'login');
    const sentToken = (emailService.sendMagicLinkEmail as Mock).mock
      .calls[0][1];

    magicTokenRepo.setNow(new Date(Date.now() + 20 * 60 * 1000));

    const result = await service.verifyMagicToken(sentToken);

    expect(result).toBeNull();
  });
});

describe('UsersService.register ad-click attribution', () => {
  it('persists the attribution and copies it onto account_created', async () => {
    const repository = buildRegisterRepository();
    const service = new UsersService(repository, buildEmailService());

    await service.register('Alex', 'hashed', 'al@example.com', '/pdf-to-anki', {
      method: 'password',
      attribution: {
        gclid: 'Cj0abc',
        utm_source: 'google',
        utm_campaign: 'notion',
      },
    });

    expect(repository.createUserAndSeedFromTombstone).toHaveBeenCalledWith(
      'Alex',
      'hashed',
      'al@example.com',
      '/pdf-to-anki',
      { gclid: 'Cj0abc', utm_source: 'google', utm_campaign: 'notion' }
    );
    expect(trackImport).toHaveBeenCalledWith(
      'account_created',
      expect.objectContaining({
        props: expect.objectContaining({
          method: 'password',
          signup_origin: '/pdf-to-anki',
          gclid: 'Cj0abc',
          utm_source: 'google',
          utm_campaign: 'notion',
        }),
      })
    );
  });
});

describe('UsersService.hasClaudeCardsByDefault', () => {
  function repositoryWith(
    stored: Record<string, string> | null,
    latestToggle: string | null
  ) {
    return {
      getCardOptions: vi.fn().mockResolvedValue(stored),
      latestAiToggleEventName: vi.fn().mockResolvedValue(latestToggle),
    } as unknown as UsersRepository;
  }

  it('is on for a paying account that never stored an AI setting', async () => {
    const service = new UsersService(
      repositoryWith({}, null),
      buildEmailService()
    );

    expect(await service.hasClaudeCardsByDefault(9, true)).toBe(true);
  });

  it('is off for a paying account with a stored off and no recorded toggle', async () => {
    const service = new UsersService(
      repositoryWith({ 'claude-ai-flashcards': 'false' }, null),
      buildEmailService()
    );

    expect(await service.hasClaudeCardsByDefault(9, true)).toBe(false);
  });

  it('is off for a paying account whose latest AI toggle was off', async () => {
    const service = new UsersService(
      repositoryWith(
        { 'claude-ai-flashcards': 'false' },
        'upload_ai_turned_off'
      ),
      buildEmailService()
    );

    expect(await service.hasClaudeCardsByDefault(9, true)).toBe(false);
  });

  it('is off for a free account without reading its history', async () => {
    const repository = repositoryWith(null, null);
    const service = new UsersService(repository, buildEmailService());

    expect(await service.hasClaudeCardsByDefault(9, false)).toBe(false);
    expect(repository.latestAiToggleEventName).not.toHaveBeenCalled();
  });
});
