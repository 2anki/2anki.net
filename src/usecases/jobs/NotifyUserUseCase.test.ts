import { vi, type MockInstance } from 'vitest';

const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import UsersRepository from '../../data_layer/UsersRepository';
import ParserRules from '../../lib/parser/ParserRules';
import { EmailService } from '../../services/EmailService/EmailService';
import { DEFAULT_SENDER } from '../../services/EmailService/constants';
import { NotifyUserUseCase } from './NotifyUserUseCase';

const APKG = Buffer.from('apkg-bytes');

interface SentMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: { filename: string }[];
}

function lastMessage(): SentMessage {
  const calls = send.mock.calls;
  return calls[calls.length - 1][0] as SentMessage;
}

function makeRules(emailNotification: boolean): ParserRules {
  const rules = new ParserRules();
  rules.EMAIL_NOTIFICATION = emailNotification;
  return rules;
}

function makeUsersRepository(
  getEmailById: () => Promise<string | undefined>
): UsersRepository {
  return { getEmailById: vi.fn(getEmailById) } as unknown as UsersRepository;
}

function useCaseFor(
  email: string | undefined,
  language: string | null = null
): NotifyUserUseCase {
  return new NotifyUserUseCase(
    makeUsersRepository(async () => email),
    () =>
      new EmailService(
        'test-key',
        DEFAULT_SENDER,
        async () => false,
        async () => language
      )
  );
}

const baseInput = {
  owner: 'user-1',
  key: 'upload-key',
  deckName: 'Organic Chemistry Ch. 4',
  apkg: APKG,
  cardCount: 34,
};

describe('NotifyUserUseCase', () => {
  const originalEnv = { ...process.env };
  let errorSpy: MockInstance;

  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue([{ statusCode: 202 }, {}]);
    process.env.DOMAIN = 'https://2anki.net';
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('names the attached deck by its title in the subject, body and file name', async () => {
    await useCaseFor('a@example.com').execute({
      ...baseInput,
      rules: makeRules(true),
      size: 5,
    });

    const msg = lastMessage();
    expect(msg.subject).toBe('Your «Organic Chemistry Ch. 4» deck is ready');
    expect(msg.html).toContain('Organic Chemistry Ch. 4');
    expect(msg.text).toBe(
      'Your deck is ready: Organic Chemistry Ch. 4, 34 cards. It is attached to this email.'
    );
    expect(msg.attachments?.[0].filename).toBe('Organic Chemistry Ch. 4.apkg');
  });

  it('names a deck over 24 MB by its title in the link email', async () => {
    await useCaseFor('a@example.com').execute({
      ...baseInput,
      rules: makeRules(true),
      size: 25,
    });

    const msg = lastMessage();
    expect(msg.subject).toBe('Your «Organic Chemistry Ch. 4» deck is ready');
    expect(msg.html).toContain('Organic Chemistry Ch. 4');
    expect(msg.html).toContain('https://2anki.net/api/download/u/upload-key');
    expect(msg.text).toContain('Your deck is ready: Organic Chemistry Ch. 4');
    expect(msg.attachments).toBeUndefined();
  });

  it('falls back to Untitled deck when the title is blank', async () => {
    await useCaseFor('a@example.com').execute({
      ...baseInput,
      deckName: '   ',
      rules: makeRules(true),
      size: 5,
    });

    const msg = lastMessage();
    expect(msg.subject).toBe('Your deck is ready');
    expect(msg.html).toContain('Untitled deck');
    expect(msg.text).toContain('Your deck is ready: Untitled deck');
    expect(msg.attachments?.[0].filename).toBe('Untitled deck.apkg');
  });

  it('falls back to Unbenannter Stapel for a German account', async () => {
    await useCaseFor('de@example.com', 'de').execute({
      ...baseInput,
      deckName: '   ',
      rules: makeRules(true),
      size: 5,
    });

    const msg = lastMessage();
    expect(msg.subject).toBe('Dein Stapel ist fertig');
    expect(msg.html).toContain('Unbenannter Stapel');
    expect(msg.attachments?.[0].filename).toBe('Unbenannter Stapel.apkg');
  });

  it.each([5, 25])(
    'puts a space after the dot in a dotted title in the %i MB email',
    async (size) => {
      await useCaseFor('a@example.com').execute({
        ...baseInput,
        deckName: 'Week 2.Review',
        rules: makeRules(true),
        size,
      });

      const msg = lastMessage();
      expect(msg.subject).toBe('Your «Week 2. Review» deck is ready');
      expect(msg.html).toContain('Week 2. Review');
      expect(msg.text).toContain('Your deck is ready: Week 2. Review');
    }
  );

  it('keeps the dots in the attachment name', async () => {
    await useCaseFor('a@example.com').execute({
      ...baseInput,
      deckName: 'ASP.NET Core',
      rules: makeRules(true),
      size: 5,
    });

    const msg = lastMessage();
    expect(msg.subject).toBe('Your «ASP. NET Core» deck is ready');
    expect(msg.attachments?.[0].filename).toBe('ASP.NET Core.apkg');
  });

  it('escapes markup in the title in the html body', async () => {
    await useCaseFor('a@example.com').execute({
      ...baseInput,
      deckName: '<img src=x onerror=alert(1)> Notes',
      rules: makeRules(true),
      size: 25,
    });

    const msg = lastMessage();
    expect(msg.html).toContain('&lt;img src=x onerror=alert(1)&gt; Notes');
    expect(msg.html).not.toContain('<img src=x');
  });

  it('keeps dollar patterns in the title literal in the html body', async () => {
    await useCaseFor('a@example.com').execute({
      ...baseInput,
      deckName: "Costs $& and $' in 2026",
      rules: makeRules(true),
      size: 25,
    });

    const msg = lastMessage();
    expect(msg.html).toContain('Costs $&amp; and $&#39; in 2026');
    expect(msg.html).not.toContain('{{deckName}}');
  });

  it('keeps a line break in the title out of the subject header', async () => {
    await useCaseFor('a@example.com').execute({
      ...baseInput,
      deckName: 'Week 1\r\nBcc: someone',
      rules: makeRules(true),
      size: 5,
    });

    expect(lastMessage().subject).toBe(
      'Your «Week 1 Bcc: someone» deck is ready'
    );
  });

  it.each([5, 25])(
    'keeps a link in the title out of the whole %i MB email',
    async (size) => {
      await useCaseFor('a@example.com').execute({
        ...baseInput,
        deckName: 'Physics (see https://evil.example/claim)',
        rules: makeRules(true),
        size,
      });

      const msg = lastMessage();
      expect(msg.subject).toBe('Your deck is ready');
      expect(msg.html).toContain('Untitled deck');
      expect(msg.html).not.toContain('evil.example');
      expect(msg.html).not.toContain('Physics (see');
      expect(msg.text).not.toContain('evil.example');
    }
  );

  it('falls back to Untitled deck when the title is not a string', async () => {
    await useCaseFor('a@example.com').execute({
      ...baseInput,
      deckName: { text: 'evil.example' } as unknown as string,
      rules: makeRules(true),
      size: 5,
    });

    expect(lastMessage().subject).toBe('Your deck is ready');
  });

  it.each([5, 25])(
    'keeps template placeholders in the title literal in the %i MB email',
    async (size) => {
      const deckName = '{{heading}} {{link}} {{cta}} {{cardCountSuffix}}';

      await useCaseFor('a@example.com').execute({
        ...baseInput,
        deckName,
        rules: makeRules(true),
        size,
      });

      const msg = lastMessage();
      expect(msg.subject).toBe(`Your «${deckName}» deck is ready`);
      expect(msg.html).toContain(
        `<span style="font-weight: 500;">${deckName}</span>, 34 cards`
      );
    }
  );

  it('renders the link email in German for a German account', async () => {
    await useCaseFor('de@example.com', 'de').execute({
      ...baseInput,
      deckName: 'Organische Chemie',
      rules: makeRules(true),
      size: 25,
    });

    const msg = lastMessage();
    expect(msg.subject).toBe('Dein Stapel «Organische Chemie» ist fertig');
    expect(msg.html).toContain('<html lang="de">');
    expect(msg.html).toContain('Dein Stapel ist fertig');
    expect(msg.html).toContain('Stapel herunterladen');
    expect(msg.html).toContain('03:00 UTC');
    expect(msg.html).not.toContain('Download deck');
    expect(msg.text).toContain('Dein Stapel ist fertig: Organische Chemie');
  });

  it('renders the link email in English for an account in a language emails do not carry', async () => {
    await useCaseFor('fr@example.com', 'fr').execute({
      ...baseInput,
      rules: makeRules(true),
      size: 25,
    });

    const msg = lastMessage();
    expect(msg.html).toContain('<html lang="en">');
    expect(msg.html).toContain(
      'On the free plan, decks are removed in the daily cleanup at 03:00 UTC, so download it before then. While a paid plan is active, it stays in your account.'
    );
    expect(msg.html).toContain('Download deck');
  });

  it('resolves and logs without the address when the provider refuses the mail', async () => {
    send.mockRejectedValue(
      Object.assign(new Error('Forbidden for a@example.com'), { code: 403 })
    );

    await expect(
      useCaseFor('a@example.com').execute({
        ...baseInput,
        rules: makeRules(true),
        size: 5,
      })
    ).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalledWith(
      '[notify] deck-ready email failed',
      expect.objectContaining({ owner: 'user-1', variant: 'attachment' })
    );
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain('a@example.com');
  });

  it('resolves and logs when the address lookup fails', async () => {
    const useCase = new NotifyUserUseCase(
      makeUsersRepository(async () => {
        throw new Error('connection reset');
      }),
      () => new EmailService('test-key', DEFAULT_SENDER)
    );

    await expect(
      useCase.execute({ ...baseInput, rules: makeRules(true), size: 5 })
    ).resolves.toBeUndefined();

    expect(send).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      '[notify] deck-ready email failed',
      expect.objectContaining({ owner: 'user-1' })
    );
  });

  it('sends nothing for a deck over 24 MB when email is off', async () => {
    await useCaseFor('a@example.com').execute({
      ...baseInput,
      rules: makeRules(false),
      size: 25,
    });

    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing when email is off and the deck is small', async () => {
    const usersRepository = makeUsersRepository(async () => 'c@example.com');
    const useCase = new NotifyUserUseCase(
      usersRepository,
      () => new EmailService('test-key', DEFAULT_SENDER)
    );

    await useCase.execute({ ...baseInput, rules: makeRules(false), size: 5 });

    expect(usersRepository.getEmailById).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('skips sending when the user has no email on file', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await useCaseFor(undefined).execute({
      ...baseInput,
      rules: makeRules(true),
      size: 5,
    });

    expect(send).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledWith(
      '[notify] skipping email — no address on file',
      { owner: 'user-1' }
    );
  });
});
