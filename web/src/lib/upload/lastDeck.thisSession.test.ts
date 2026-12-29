import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserSessionForGuestRecord, isThisBrowserSession } from './lastDeck';

const SESSION = '3f2a9c1e-5b7d-4e8f-9a0b-1c2d3e4f5a6b';

function documentWithCookie(cookie: string): Pick<Document, 'cookie'> {
  return {
    get cookie() {
      return cookie;
    },
    set cookie(_ignored: string) {},
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('isThisBrowserSession', () => {
  it('matches a record made in this browser session', () => {
    vi.stubGlobal(
      'document',
      documentWithCookie(`2anki_deck_session=${SESSION}`)
    );

    expect(isThisBrowserSession(SESSION)).toBe(true);
  });

  it('never matches a guest record saved before records carried a session', () => {
    vi.stubGlobal(
      'document',
      documentWithCookie(`2anki_deck_session=${SESSION}`)
    );

    expect(isThisBrowserSession(undefined)).toBe(false);
  });

  it('never matches on a browser that refuses the session cookie', () => {
    vi.stubGlobal('document', documentWithCookie(''));

    expect(browserSessionForGuestRecord()).toBeNull();
    expect(isThisBrowserSession(undefined)).toBe(false);
  });

  it('never matches on a browser without crypto.randomUUID', () => {
    vi.stubGlobal('document', documentWithCookie(''));
    vi.stubGlobal('crypto', {});

    expect(browserSessionForGuestRecord()).toBeNull();
    expect(isThisBrowserSession(undefined)).toBe(false);
  });
});
