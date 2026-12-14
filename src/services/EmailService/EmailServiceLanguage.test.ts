import { vi } from 'vitest';
const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import { EmailService } from './EmailService';
import { DEFAULT_SENDER } from './constants';

const MASCOT = '2anki.net/mascot/navbar-logo.png';
const FOOTER = 'Turn what you study into Anki flashcards.';

function lastMessage() {
  const calls = send.mock.calls;
  return calls[calls.length - 1][0] as {
    to: string;
    subject: string;
    html: string;
    text: string;
  };
}

function serviceFor(language: string | null) {
  return new EmailService(
    'test-key',
    DEFAULT_SENDER,
    undefined,
    async () => language
  );
}

describe('EmailService renders copy in the recipient language', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DOMAIN = 'https://2anki.net';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe('magic link sign-in', () => {
    it('renders German login copy for a de recipient', async () => {
      await serviceFor('de').sendMagicLinkEmail(
        'de-user@example.com',
        'tok-3',
        'login'
      );

      const msg = lastMessage();
      expect(msg.subject).toBe('Dein 2anki-Anmeldelink');
      expect(msg.html).toContain('Bei 2anki.net anmelden');
      expect(msg.html).toContain('Dieser Link läuft in 15 Minuten ab.');
      expect(msg.html).toContain('https://2anki.net/auth/magic?token=tok-3');
      expect(msg.text).toContain('Melde dich mit diesem Link');
      expect(msg.html).not.toContain('{{expiry}}');
      expect(msg.html).not.toContain('{{buttonText}}');
    });

    it('renders English login copy for an unknown recipient', async () => {
      await serviceFor(null).sendMagicLinkEmail(
        'unknown@example.com',
        'tok-4',
        'login'
      );

      const msg = lastMessage();
      expect(msg.subject).toBe('Your 2anki login link');
      expect(msg.html).toContain('Sign in to 2anki.net');
      expect(msg.html).toContain('This link expires in 15 minutes.');
    });
  });

  describe('deck ready', () => {
    it('renders German deck-ready copy for a de recipient', async () => {
      await serviceFor('de').sendConversionEmail(
        'de-user@example.com',
        'Organische Chemie',
        Buffer.from('apkg'),
        34
      );

      const msg = lastMessage();
      expect(msg.subject).toBe('Dein Stapel «Organische Chemie» ist fertig');
      expect(msg.html).toContain('Dein Stapel ist fertig');
      expect(msg.html).toContain('34 Karten');
      expect(msg.html).toContain('Organische Chemie');
      expect(msg.text).toBe(
        'Dein Stapel ist fertig: Organische Chemie, 34 Karten. Er hängt an dieser E-Mail.'
      );
      expect(msg.html).not.toContain('{{deckName}}');
      expect(msg.html).not.toContain('{{disclaimerPrefix}}');
    });

    it('renders English deck-ready copy for an unknown recipient', async () => {
      await serviceFor(null).sendConversionEmail(
        'unknown@example.com',
        'Organic Chemistry',
        Buffer.from('apkg'),
        34
      );

      const msg = lastMessage();
      expect(msg.subject).toBe('Your «Organic Chemistry» deck is ready');
      expect(msg.html).toContain('34 cards');
      expect(msg.text).toBe(
        'Your deck is ready: Organic Chemistry, 34 cards. It is attached to this email.'
      );
    });
  });

  describe('re-engagement', () => {
    it('renders German copy and keeps the unsubscribe footer for a de recipient', async () => {
      await serviceFor('de').sendReEngagementEmail(
        'de-user@example.com',
        'Lena',
        'tok-re'
      );

      const msg = lastMessage();
      expect(msg.subject).toBe('Machst du Karten noch von Hand?');
      expect(msg.html).toContain('Hallo Lena,');
      expect(msg.html).toContain('>Ersten Stapel erstellen</a>');
      expect(msg.html).toContain('Keine E-Mails wie diese? Abmelden');
      expect(msg.html).toContain(
        'href="https://2anki.net/unsubscribe?uid=tok-re"'
      );
      expect(msg.html).not.toContain('{{unsubscribeUrl}}');
      expect(msg.html).not.toContain('{{body}}');
      expect(msg.html).not.toContain('{{name}}');
      expect(msg.text).toContain('Hallo Lena,');
      expect(msg.text).toContain('Das 2anki-Team');
      expect(msg.text).toContain(
        'Ersten Stapel erstellen: https://2anki.net/r/email?t=tok-re&c=reengagement&to=/upload'
      );
    });

    it.each([
      [
        'German',
        'de',
        'Sieh dir an, wie es funktioniert (60 Sek.)',
        'in unter einer Minute in einen Anki-Stapel.',
        'Füge eine Notion-Seiten-URL ein',
      ],
      [
        'English',
        null,
        'Watch how it works (60 sec)',
        'into an Anki deck in under a minute.',
        'Paste a Notion page URL',
      ],
    ])(
      'keeps the video line between the first paragraph and the next in the %s text',
      async (_label, language, caption, before, after) => {
        await serviceFor(language).sendReEngagementEmail(
          'someone@example.com',
          'Sam',
          'tok-video'
        );

        const { text } = lastMessage();
        expect(text).toContain(
          `${before}\n\n${caption}: https://www.youtube.com/watch?v=UnTo_fN1jpc\n\n${after}`
        );
        expect(
          text.endsWith('https://2anki.net/unsubscribe?uid=tok-video')
        ).toBe(true);
      }
    );

    it('links the button to the uploader through the click tracker', async () => {
      await serviceFor(null).sendReEngagementEmail(
        'unknown@example.com',
        'Sam',
        'tok-re3'
      );

      const msg = lastMessage();
      expect(msg.html).toContain(
        'href="https://2anki.net/r/email?t=tok-re3&c=reengagement&to=/upload"'
      );
      expect(msg.html).toContain('>Make your first deck</a>');
      expect(msg.text).toContain(
        'Make your first deck: https://2anki.net/r/email?t=tok-re3&c=reengagement&to=/upload'
      );
    });

    it.each([
      ['German', 'de'],
      ['English', null],
    ])(
      'has no survey link and no unfilled link in the %s email',
      async (_label, language) => {
        await serviceFor(language).sendReEngagementEmail(
          'someone@example.com',
          'Sam',
          'tok-re4'
        );

        const msg = lastMessage();
        expect(`${msg.html}\n${msg.text}`).not.toMatch(
          /feedback\/onboarding|\{\{ctaUrl\}\}|\{\{surveyUrl\}\}/
        );
      }
    );

    it('renders English copy for an unknown recipient', async () => {
      await serviceFor(null).sendReEngagementEmail(
        'unknown@example.com',
        'Sam',
        'tok-re2'
      );

      const msg = lastMessage();
      expect(msg.subject).toBe('Still making cards by hand?');
      expect(msg.html).toContain('Hi Sam,');
      expect(msg.html).toContain("Don't want emails like this? Unsubscribe");
      expect(msg.html).toContain(
        'href="https://2anki.net/unsubscribe?uid=tok-re2"'
      );
    });
  });

  describe('inactivity warning', () => {
    const DELETES_ON = new Date('2026-12-27T10:00:00Z');

    function firstParagraph(html: string): string {
      return html.match(/<p[^>]*>([^<]*)<\/p>/)?.[1] ?? '';
    }

    it.each([
      [null, 'Your 2anki account will be deleted on 27 December 2026'],
      ['de', 'Dein 2anki-Konto wird am 27. Dezember 2026 gelöscht'],
    ])(
      'names the deletion and its date in the subject (%s)',
      async (language, subject) => {
        await serviceFor(language).sendInactivityWarningEmail(
          'reader@example.com',
          'tok-inact',
          DELETES_ON,
          { deckName: 'Organic Chemistry' }
        );

        const msg = lastMessage();
        expect(msg.subject).toBe(subject);
        expect(msg.html).toContain(`<title>${subject}</title>`);
      }
    );

    it.each([
      [
        null,
        { deckName: 'Organic Chemistry' },
        "We'll delete your 2anki account on 27 December 2026 because it hasn't been used in 6 months. Your decks on 2anki go with it. Your last deck was Organic Chemistry. Signing in once before then keeps your account.",
      ],
      [
        null,
        null,
        "We'll delete your 2anki account on 27 December 2026 because it hasn't been used in 6 months. Signing in once before then keeps it.",
      ],
      [
        'de',
        { deckName: 'Organische Chemie' },
        'Wir löschen dein 2anki-Konto am 27. Dezember 2026, weil es seit 6 Monaten nicht genutzt wurde. Deine Stapel auf 2anki werden mit gelöscht. Dein letzter Stapel war Organische Chemie. Eine Anmeldung vor diesem Datum genügt, und dein Konto bleibt erhalten.',
      ],
      [
        'de',
        null,
        'Wir löschen dein 2anki-Konto am 27. Dezember 2026, weil es seit 6 Monaten nicht genutzt wurde. Eine Anmeldung vor diesem Datum genügt, und es bleibt erhalten.',
      ],
    ])(
      'opens with what is deleted, when, and that one sign-in keeps it (%s, %j)',
      async (language, lastConversion, opening) => {
        await serviceFor(language).sendInactivityWarningEmail(
          'reader@example.com',
          'tok-inact',
          DELETES_ON,
          lastConversion
        );

        expect(firstParagraph(lastMessage().html)).toBe(opening);
      }
    );

    it.each([
      [null, 'Sign in to keep your account'],
      ['de', 'Anmelden und Konto behalten'],
    ])('has one button, and it goes to sign-in (%s)', async (language, cta) => {
      await serviceFor(language).sendInactivityWarningEmail(
        'reader@example.com',
        'tok-inact',
        DELETES_ON,
        null
      );

      const html = lastMessage().html;
      const links = [...html.matchAll(/<a href="([^"]+)"/g)].map(
        (match) => match[1]
      );
      expect(links).toEqual([
        'https://2anki.net/r/email?t=tok-inact&c=inactivity&to=/login',
        'https://2anki.net',
      ]);
      expect(html).toContain(`>${cta}</a>`);
    });

    it.each([null, 'de'])(
      'carries no pass pitch and no unsubscribe link (%s)',
      async (language) => {
        await serviceFor(language).sendInactivityWarningEmail(
          'reader@example.com',
          'tok-inact',
          DELETES_ON,
          { deckName: 'Organic Chemistry' }
        );

        const { html, text } = lastMessage();
        expect(html).not.toMatch(/Pass|unsubscribe|Abmelden|\{\{/i);
        expect(text).not.toMatch(/Pass|unsubscribe|Abmelden/i);
      }
    );

    it('says downloaded decks stay in Anki only when there are decks', async () => {
      await serviceFor(null).sendInactivityWarningEmail(
        'reader@example.com',
        'tok-inact',
        DELETES_ON,
        { deckName: 'Organic Chemistry' }
      );
      expect(lastMessage().text).toContain(
        'Decks you already downloaded to Anki stay in Anki.'
      );

      await serviceFor(null).sendInactivityWarningEmail(
        'reader@example.com',
        'tok-inact',
        DELETES_ON,
        null
      );
      expect(lastMessage().text).not.toMatch(/decks|downloaded/i);
    });

    it('keeps the German no-deck notice free of decks and files', async () => {
      await serviceFor('de').sendInactivityWarningEmail(
        'de-user@example.com',
        'tok-inact',
        DELETES_ON,
        null
      );

      expect(lastMessage().html).not.toMatch(/Stapel|Dateien/);
      expect(lastMessage().html).toContain('<html lang="de">');
    });
  });

  describe('abandoned checkout recovery', () => {
    it('renders German copy and keeps the unsubscribe footer for a de recipient', async () => {
      await serviceFor('de').sendAbandonedCheckoutRecoveryEmail(
        'de-user@example.com',
        'tok-checkout'
      );

      const msg = lastMessage();
      expect(msg.subject).toBe(
        'Dein Bezahlvorgang bei 2anki ist nicht abgeschlossen'
      );
      expect(msg.html).toContain('Dafür wurde dir nichts berechnet');
      expect(msg.html).toContain('weder ein Abo noch ein Pass gestartet');
      expect(msg.html).toContain('Zurück zum Bezahlvorgang');
      expect(msg.html).not.toContain('Pro-Abo');
      expect(msg.html).toContain('Das 2anki-Team');
      expect(msg.html).toContain('Keine E-Mails wie diese? Abmelden');
      expect(msg.html).toContain(
        'href="https://2anki.net/unsubscribe?uid=tok-checkout"'
      );
      expect(msg.html).toContain(
        'https://2anki.net/checkout/resume?token=tok-checkout'
      );
      expect(msg.html).not.toContain('{{unsubscribeUrl}}');
      expect(msg.html).not.toContain('{{link}}');
    });

    it('renders English copy for an unknown recipient', async () => {
      await serviceFor(null).sendAbandonedCheckoutRecoveryEmail(
        'unknown@example.com',
        'tok-checkout2'
      );

      const msg = lastMessage();
      expect(msg.subject).toBe("You didn't finish checking out on 2anki");
      expect(msg.html).toContain("You weren't charged for this checkout");
      expect(msg.html).toContain("it didn't start a subscription or a pass");
      expect(msg.html).toContain('Return to checkout');
      expect(msg.html).not.toContain('Pro subscription');
      expect(msg.html).toContain("Don't want emails like this? Unsubscribe");
    });

    it('renders English copy for a recipient in a locale without email strings', async () => {
      await serviceFor('fr').sendAbandonedCheckoutRecoveryEmail(
        'fr-user@example.com',
        'tok-checkout3'
      );

      const msg = lastMessage();
      expect(msg.subject).toBe("You didn't finish checking out on 2anki");
      expect(msg.html).toContain("You weren't charged for this checkout");
    });
  });

  describe('semester renewal', () => {
    it('renders German copy with the German end date and unsubscribe footer', async () => {
      await serviceFor('de').sendSemesterRenewalEmail(
        'de-user@example.com',
        'tok-renewal',
        new Date('2027-01-24T15:00:00.000Z')
      );

      const msg = lastMessage();
      expect(msg.subject).toBe(
        'Dein Semester Pass endet am 24. Januar 2027 um 15:00 UTC'
      );
      expect(msg.html).toContain('Semester Pass verlängern');
      expect(msg.html).toContain('Das 2anki-Team');
      expect(msg.html).toContain('Keine E-Mails wie diese? Abmelden');
      expect(msg.html).toContain(MASCOT);
      expect(msg.html).toContain(FOOTER);
    });
  });

  describe('pass ending', () => {
    it('renders German copy with the pass name and unsubscribe footer', async () => {
      await serviceFor('de').sendPassEndingEmail(
        'de-user@example.com',
        'tok-pass',
        'Week Pass'
      );

      const msg = lastMessage();
      expect(msg.subject).toBe('Dein Week Pass endet morgen');
      expect(msg.html).toContain('Dein Week Pass endet in etwa einem Tag.');
      expect(msg.html).toContain('Mit Pro');
      expect(msg.html).toContain('Pro starten');
      expect(msg.html).toContain('Das 2anki-Team');
      expect(msg.html).toContain('Keine E-Mails wie diese? Abmelden');
      expect(msg.html).toContain(
        'href="https://2anki.net/unsubscribe?uid=tok-pass"'
      );
      expect(msg.html).not.toContain('{{passLabel}}');
      expect(msg.html).not.toContain('{{cta}}');
      expect(msg.html).not.toContain('{{unsubscribeUrl}}');
      expect(msg.html).not.toContain('Unlimited');
    });

    it('renders English copy that says Pro for an unknown recipient', async () => {
      await serviceFor(null).sendPassEndingEmail(
        'unknown@example.com',
        'tok-pass2',
        'Day Pass'
      );

      const msg = lastMessage();
      expect(msg.subject).toBe('Your Day Pass ends tomorrow');
      expect(msg.html).toContain('With Pro');
      expect(msg.html).toContain('Start Pro');
      expect(msg.html).not.toContain('Unlimited');
      expect(msg.html).toContain("Don't want emails like this? Unsubscribe");
    });
  });

  describe('required structural blocks survive substitution', () => {
    it('keeps the mascot header, support address, and footer in German', async () => {
      await serviceFor('de').sendConversionEmail(
        'de-user@example.com',
        'Biologie',
        Buffer.from('apkg'),
        12
      );

      const msg = lastMessage();
      expect(msg.html).toContain(MASCOT);
      expect(msg.html).toContain('support@2anki.net');
      expect(msg.html).toContain(FOOTER);
    });

    it('keeps the mascot header and footer on the German reset email', async () => {
      await serviceFor('de').sendMagicLinkEmail(
        'de-user@example.com',
        'tok-5',
        'password_reset'
      );

      const msg = lastMessage();
      expect(msg.html).toContain(MASCOT);
      expect(msg.html).toContain(FOOTER);
    });
  });

  it('defaults to English when the language lookup throws', async () => {
    const service = new EmailService(
      'test-key',
      DEFAULT_SENDER,
      undefined,
      async () => {
        throw new Error('db down');
      }
    );

    await service.sendMagicLinkEmail('user@example.com', 'tok-6', 'login');

    const msg = lastMessage();
    expect(msg.subject).toBe('Your 2anki login link');
  });
});
