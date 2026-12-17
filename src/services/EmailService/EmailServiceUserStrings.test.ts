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
import * as cheerio from 'cheerio';
import { EmailService } from './EmailService';

function serviceFor(language: string | null) {
  return new EmailService(
    'test-key',
    '2anki.net <info@2anki.net>',
    async () => false,
    async () => language
  );
}

function lastMessage() {
  return send.mock.calls[send.mock.calls.length - 1][0] as {
    html: string;
    text: string;
  };
}

function rendered(html: string) {
  return cheerio.load(html)('body').text().replace(/\s+/g, ' ');
}

const INJECTED = '<img src=x onerror=alert(1)>';

beforeEach(() => {
  send.mockClear();
});

describe('inactivity warning deck name', () => {
  async function warn(deckName: string, language: string | null = null) {
    await serviceFor(language).sendInactivityWarningEmail(
      'reader@example.com',
      'tok',
      new Date('2026-12-27T10:00:00Z'),
      { deckName }
    );
    return lastMessage();
  }

  it('shows markup in a deck name as text', async () => {
    const message = await warn(INJECTED);

    expect(message.html).not.toContain('<img src=x');
    expect(message.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(message.text).toContain(`was ${INJECTED}.`);
  });

  it('keeps a domain in a deck name from becoming a link', async () => {
    const message = await warn('Visit evil.example');

    expect(message.text).toContain('was Visit evil. example.');
    expect(message.html).not.toContain('evil.example');
  });

  it.each([
    [null, 'was Untitled deck.'],
    ['de', 'war Unbenannter Stapel.'],
  ])('names no deck when the name is a URL (%s)', async (language, line) => {
    const message = await warn('https://evil.example/reset', language);

    expect(message.text).toContain(line);
    expect(message.html).not.toContain('evil');
  });

  it.each(["Bob's Biology & Chemistry", 'Anatomy 1.5', 'Costs $$ and $&'])(
    'reads the ordinary name %s as written',
    async (deckName) => {
      const message = await warn(deckName);

      expect(message.text).toContain(`was ${deckName}.`);
      expect(rendered(message.html)).toContain(`was ${deckName}.`);
    }
  );

  it('leaves the template placeholders alone when the name spells one', async () => {
    const message = await warn('{{date}} {{followUp}}');

    expect(message.text).toContain('was {{date}} {{followUp}}.');
    expect(message.text).toContain('on 27 December 2026 because');
    expect(message.text).toContain('Reply to this email with any questions.');
  });
});

describe('re-engagement name', () => {
  async function greet(name: string, language: string | null = null) {
    await serviceFor(language).sendReEngagementEmail(
      'reader@example.com',
      name,
      'tok'
    );
    return lastMessage();
  }

  it('shows markup in a name as text', async () => {
    const message = await greet(INJECTED);

    expect(message.html).not.toContain('<img src=x');
    expect(message.html).toContain('Hi &lt;img src=x onerror=alert(1)&gt;,');
  });

  it('keeps a domain in a name from becoming a link', async () => {
    const message = await greet('evil.example');

    expect(message.text).toContain('Hi evil. example,');
    expect(message.html).not.toContain('evil.example');
  });

  it.each([
    [null, 'Hi there,'],
    ['de', 'Hallo du,'],
  ])('greets a URL name without it (%s)', async (language, greeting) => {
    const message = await greet('https://evil.example', language);

    expect(message.text).toContain(greeting);
    expect(rendered(message.html)).toContain(greeting);
    expect(message.html).not.toContain('evil');
  });

  it.each(['Sam', "Siobhan O'Brien", 'Dr. Ng', 'A$$ & $&'])(
    'reads the ordinary name %s as written',
    async (name) => {
      const message = await greet(name);

      expect(message.text).toContain(`Hi ${name},`);
      expect(rendered(message.html)).toContain(`Hi ${name},`);
    }
  );
});

describe.each([
  [
    'subscription cancelled',
    (name: string) =>
      serviceFor(null).sendSubscriptionCancelledEmail(
        'payer@example.com',
        name,
        'sub_user_strings'
      ),
  ],
  [
    'scheduled cancellation',
    (name: string) =>
      serviceFor(null).sendSubscriptionScheduledCancellationEmail(
        'payer@example.com',
        name,
        new Date('2027-01-15T12:00:00Z')
      ),
  ],
])('%s name', (_name, deliver) => {
  async function greet(name: string) {
    await deliver(name);
    return lastMessage();
  }

  beforeEach(() => {
    vi.spyOn(fs, 'existsSync').mockReturnValue(false);
    vi.spyOn(fs, 'mkdirSync').mockImplementation(() => undefined);
    vi.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows markup in a name as text', async () => {
    const message = await greet(INJECTED);

    expect(message.html).not.toContain('<img src=x');
    expect(message.html).toContain('Hi &lt;img src=x onerror=alert(1)&gt;,');
  });

  it('keeps a domain in a name from becoming a link', async () => {
    const message = await greet('evil.example');

    expect(message.text).toContain('Hi evil. example,');
    expect(message.html).not.toContain('evil.example');
  });

  it.each(['', 'https://evil.example'])(
    'greets the unusable name "%s" without it',
    async (name) => {
      const message = await greet(name);

      expect(message.text).toContain('Hi there,');
      expect(message.html).not.toContain('evil');
    }
  );

  it.each(['Sam', "Siobhan O'Brien", 'A$$ & $&'])(
    'reads the ordinary name %s as written',
    async (name) => {
      const message = await greet(name);

      expect(message.text).toContain(`Hi ${name},`);
      expect(rendered(message.html)).toContain(`Hi ${name},`);
    }
  );
});

describe.each([
  [
    'subscription recovery',
    (address: string) =>
      serviceFor(null).sendSubscriptionRecoveryEmail(
        'payer@example.com',
        address
      ),
  ],
  [
    'confirm email notice',
    (address: string) => serviceFor(null).sendConfirmEmailNotice(address),
  ],
  [
    'confirm email follow-up',
    (address: string) =>
      serviceFor(null).sendConfirmEmailFollowUp(address, 'sign-in-token'),
  ],
])('%s address', (_name, deliver) => {
  it('shows markup in an address as text', async () => {
    await deliver('"<b>x</b>"@example.com');

    expect(lastMessage().html).not.toContain('<b>x</b>');
    expect(lastMessage().html).toContain(
      '&quot;&lt;b&gt;x&lt;/b&gt;&quot;@example.com'
    );
  });

  it.each(["o'brien+a&b@example.com", 'pay$$me$&@example.com'])(
    'keeps the address %s exact',
    async (address) => {
      await deliver(address);

      expect(lastMessage().text).toContain(address);
      expect(rendered(lastMessage().html)).toContain(address);
    }
  );
});
