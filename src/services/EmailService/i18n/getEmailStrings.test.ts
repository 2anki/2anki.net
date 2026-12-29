import { getEmailStrings, mergeStrings } from './index';
import { EmailStrings } from './types';

describe('getEmailStrings', () => {
  it('returns English copy for a null language', () => {
    const strings = getEmailStrings(null);
    expect(strings.magicLinkReset.subject).toBe('Reset your 2anki password');
    expect(strings.deckReady.heading).toBe('Your deck is ready');
    expect(strings.magicLinkLogin.cta).toBe('Sign in');
  });

  it.each(['fr', 'zh', 'ar'])(
    'returns English copy for the %s language, which emails do not localize',
    (language) => {
      const strings = getEmailStrings(language);
      expect(strings.magicLinkReset.subject).toBe('Reset your 2anki password');
      expect(strings.deckReady.cardPlural).toBe('cards');
    }
  );

  it('returns German copy for the de language', () => {
    const strings = getEmailStrings('de');
    expect(strings.magicLinkReset.subject).toBe(
      'Setze dein 2anki-Passwort zurück'
    );
    expect(strings.magicLinkReset.cta).toBe('Passwort zurücksetzen');
    expect(strings.magicLinkLogin.subject).toBe('Dein 2anki-Anmeldelink');
    expect(strings.magicLinkLogin.cta).toBe('Anmelden');
    expect(strings.deckReady.heading).toBe('Dein Stapel ist fertig');
    expect(strings.deckReady.cardPlural).toBe('Karten');
    expect(strings.deckReady.cardSingular).toBe('Karte');
  });

  it('keeps the {{link}} and {{filename}} placeholders in German copy', () => {
    const strings = getEmailStrings('de');
    expect(strings.magicLinkLogin.text).toContain('{{link}}');
    expect(strings.magicLinkReset.text).toContain('{{link}}');
    expect(strings.deckReady.subject).toContain('{{filename}}');
  });
});

describe('mergeStrings per-key English fallback', () => {
  const base: EmailStrings = getEmailStrings('en');

  it('falls back to English for a key missing from the override', () => {
    const merged = mergeStrings(base, {
      magicLinkReset: { heading: 'Passwort zurücksetzen' },
    });
    expect(merged.magicLinkReset.heading).toBe('Passwort zurücksetzen');
    expect(merged.magicLinkReset.subject).toBe('Reset your 2anki password');
    expect(merged.deckReady.heading).toBe('Your deck is ready');
  });

  it('falls back to English for an empty-string override value', () => {
    const merged = mergeStrings(base, {
      magicLinkLogin: { cta: '' },
    });
    expect(merged.magicLinkLogin.cta).toBe('Sign in');
  });

  it('returns the base unchanged when the override is undefined', () => {
    const merged = mergeStrings(base, undefined);
    expect(merged).toEqual(base);
  });
});
