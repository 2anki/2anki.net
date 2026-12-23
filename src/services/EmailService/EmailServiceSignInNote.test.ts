import { vi } from 'vitest';
const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import { DEFAULT_SENDER } from './constants';
import { EmailService } from './EmailService';
import { getEmailStrings } from './i18n';

const en = getEmailStrings(null);
const de = getEmailStrings('de');

const lastMessage = () =>
  send.mock.calls[send.mock.calls.length - 1][0] as {
    html: string;
    text: string;
  };

const serviceFor = (language: string | null) =>
  new EmailService('test-key', DEFAULT_SENDER, undefined, async () => language);

const everyNote = [en, de].flatMap((strings) =>
  Object.values(strings.magicLinkSignInNotes)
);

describe('the sign-in link email tells the owner why a password does not work', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['google', null, en.magicLinkSignInNotes.google],
    ['google', 'de', de.magicLinkSignInNotes.google],
    ['passwordRetired', null, en.magicLinkSignInNotes.passwordRetired],
    ['passwordRetired', 'de', de.magicLinkSignInNotes.passwordRetired],
  ] as const)('%s, language %s', async (note, language, expected) => {
    await serviceFor(language).sendMagicLinkEmail(
      'owner@example.com',
      'tok',
      'login',
      undefined,
      note
    );

    expect(lastMessage().html).toContain(`>${expected}</p>`);
    expect(lastMessage().text).toContain(expected);
    expect(lastMessage().text).toContain('/auth/magic?token=tok');
  });

  it.each([
    ['a sign-in link without a note', 'login', undefined],
    ['a password reset, which sets a new password', 'password_reset', 'google'],
  ] as const)('says nothing in %s', async (_label, purpose, note) => {
    await serviceFor(null).sendMagicLinkEmail(
      'owner@example.com',
      'tok',
      purpose,
      undefined,
      note
    );

    expect(lastMessage().html).not.toContain('{{note}}');
    for (const text of everyNote) {
      expect(lastMessage().html).not.toContain(text);
      expect(lastMessage().text).not.toContain(text);
    }
  });
});
