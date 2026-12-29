import {
  classifyError,
  getErrorMessage,
  classifyUploadError,
  classifyNotionTooLarge,
} from './getErrorMessage';
import type { UploadErrorBody } from '../../../types/UploadErrorBody';
import i18n from '../../../lib/i18n';
import { SignOutFailedError } from '../../../lib/errors/SignOutFailedError';
import { SignOutEverywhereFailedError } from '../../../lib/errors/SignOutEverywhereFailedError';
import { NON_ENGLISH_LANGUAGES } from '../../../lib/i18n/supportedLanguages';

describe('classifyError', () => {
  test('a failed sign-out says the user is still signed in', () => {
    const result = classifyError(new SignOutFailedError(500));
    expect(result.title).toBe("Couldn't log you out.");
    expect(result.detail).toBe(
      "You're still signed in on this device. Try again in a moment."
    );
  });

  test('a failed log out everywhere says other sessions may still be signed in', () => {
    const result = classifyError(new SignOutEverywhereFailedError(401));
    expect(result.title).toBe("Couldn't log out your other sessions.");
    expect(result.detail).toBe(
      'Other devices may still be signed in. Sign in again, then repeat Log out everywhere.'
    );
  });

  test('TypeError: Failed to fetch is a network error', () => {
    const err = new TypeError('Failed to fetch');
    expect(classifyError(err).title).toMatch(/couldn't reach 2anki/i);
  });

  test('unauthorized message indicates session expired', () => {
    expect(classifyError(new Error('unauthorized')).title).toMatch(
      /session expired/i
    );
  });

  test('"Authentication required" server message maps to session-expiry copy', () => {
    const result = classifyError(new Error('Authentication required'));
    expect(result.title).toMatch(/session expired/i);
    expect(result.detail).toMatch(/sign in/i);
  });

  test('raw JSON blob {"message":"Authentication required"} maps to session-expiry copy', () => {
    const result = classifyError('{"message":"Authentication required"}');
    expect(result.title).toMatch(/session expired/i);
    expect(result.detail).toMatch(/sign in/i);
  });

  test('session-expiry error has a Sign in actionLink pointing to /login', () => {
    const result = classifyError(new Error('Authentication required'));
    expect(result.actionLink).toMatchObject({
      text: 'Sign in',
      to: expect.stringContaining('/login'),
    });
  });

  test('object_not_found gives a Notion-page hint, not a workspace reconnect', () => {
    const result = classifyError(new Error('object_not_found'));
    expect(result.title).toBe("We couldn't open that Notion page.");
    expect(result.detail).toMatch(/Notion/i);
    expect(result.actionLink).toEqual({ text: 'Choose a page', to: '/notion' });
  });

  test('a 404 from the .apkg preview endpoint says the deck is gone, not Notion', () => {
    const err = Object.assign(
      new Error(
        'Resource not found: GET /api/apkg/deck-abc123.apkg/cards status: 404 Not Found'
      ),
      {
        status: 404,
        url: '/api/apkg/deck-abc123.apkg/cards',
      }
    );
    const result = classifyError(err);
    expect(result.title).toBe('This deck is no longer available.');
    expect(result.title).not.toMatch(/Notion/i);
    expect(result.detail).not.toMatch(/Notion/i);
    expect(result.actionLink).toEqual({
      text: 'Back to My decks',
      to: '/downloads',
    });
  });

  test('a 400 from the .apkg preview endpoint says the file is unreadable, not the debug line', () => {
    const err = Object.assign(
      new Error(
        "HTTP error! GET /api/apkg/deck-abc123.apkg/meta status: 400, message: Couldn't read this .apkg file. Export it again from Anki."
      ),
      {
        status: 400,
        url: '/api/apkg/deck-abc123.apkg/meta',
      }
    );
    const result = classifyError(err);
    expect(result).toEqual({
      title: "Couldn't read this .apkg file.",
      detail: 'Export it again from Anki, then upload the new file.',
      actionLink: { text: 'Back to My decks', to: '/downloads' },
    });
  });

  test('a 404 from a non-apkg endpoint keeps the Notion-page copy', () => {
    const err = Object.assign(
      new Error(
        'Resource not found: GET /api/notion/preview/xyz status: 404 Not Found'
      ),
      {
        status: 404,
        url: '/api/notion/preview/xyz',
      }
    );
    expect(classifyError(err).title).toBe("We couldn't open that Notion page.");
  });

  test('upload_limit_exceeded suggests upgrading', () => {
    expect(classifyError(new Error('upload_limit_exceeded')).detail).toMatch(
      /upgrade/i
    );
  });

  test('rate_limited tells the user to wait', () => {
    expect(classifyError(new Error('rate_limited')).title).toMatch(/too many/i);
  });

  test('falls back to a short server message when one is provided', () => {
    expect(classifyError(new Error('No active subscription.')).title).toBe(
      'No active subscription.'
    );
  });

  test('unknown/empty error yields generic fallback', () => {
    expect(classifyError(undefined).title).toMatch(/Something went wrong/i);
  });

  test('HTML-looking long blobs fall back rather than leaking markup', () => {
    const ugly = '<html><body>big raw stack trace…</body></html>'.repeat(20);
    expect(classifyError(new Error(ugly)).title).toMatch(
      /Something went wrong/i
    );
  });

  test('short HTML-wrapped error is stripped and shown to the user', () => {
    const htmlError = '<p>Could not create a deck using your file</p>';
    const result = classifyError(new Error(htmlError));
    expect(result.title).toBe('Could not create a deck using your file');
  });

  test('rich HTML error with links is stripped to plain text', () => {
    const htmlError =
      '<div class="info">Verify your <a href="/upload?view=template">settings</a>.</div>';
    const result = classifyError(new Error(htmlError));
    expect(result.title).toBe('Verify your settings.');
  });
});

describe('classifyError — notion_unauthorized', () => {
  it('new structured code returns reconnect copy', () => {
    const result = classifyError({
      code: 'notion_unauthorized',
      message: 'API token is invalid.',
    });
    expect(result.title).toBe('Your Notion connection expired');
    expect(result.detail).toBe(
      'Sign in to Notion again to keep converting your pages.'
    );
  });

  it('legacy text "api token is invalid" (case-insensitive) returns reconnect copy', () => {
    const result = classifyError(new Error('API token is invalid.'));
    expect(result.title).toBe('Your Notion connection expired');
    expect(result.detail).toBe(
      'Sign in to Notion again to keep converting your pages.'
    );
  });

  it('action link points to the Notion connect page', () => {
    const result = classifyError({ code: 'notion_unauthorized', message: '' });
    expect(result.actionLink).toEqual({
      text: 'Reconnect Notion',
      to: '/notion',
    });
  });
});

describe('getErrorMessage', () => {
  test('returns plain text — no HTML', () => {
    const msg = getErrorMessage(new Error('Failed to fetch'));
    expect(msg).not.toMatch(/</);
  });
});

describe('classifyUploadError', () => {
  test.each([
    [
      'user_instructions' as const,
      'Your user instructions for PDF conversion are too long.',
      'Shorten them under PDF & AI in Settings, then upload again.',
    ],
    [
      'deck_name' as const,
      'Your saved deck name is too long.',
      'Shorten it under Deck name in Settings, then upload again.',
    ],
    [
      undefined,
      'A setting saved in this browser is too long to send with your upload.',
      'Open Settings, choose Reset to defaults, and upload again.',
    ],
  ])('names the over-long setting %s', (setting, title, detail) => {
    const body: UploadErrorBody = {
      code: 'setting_too_long',
      message: 'server sentence',
      ...(setting == null ? {} : { setting }),
    };
    expect(classifyUploadError(body)).toEqual({ title, detail });
  });

  test('unsupported_format returns specific copy about file type', () => {
    const body: UploadErrorBody = {
      code: 'unsupported_format',
      message: 'original',
    };
    const result = classifyUploadError(body);
    expect(result.title).toBe("This file type isn't supported.");
    expect(result.detail).toBe(
      'Use .zip, .html, .md, .pdf, .docx, .xlsx, .pptx, .csv, .epub, .opml, or .txt.'
    );
  });

  test('unsupported_format detail names every shared accepted format', async () => {
    const { ACCEPTED_FORMATS } =
      await import('../../../pages/UploadPage/helpers/getAcceptedContentTypes');
    const body: UploadErrorBody = {
      code: 'unsupported_format',
      message: 'original',
    };
    const detail = classifyUploadError(body).detail ?? '';
    for (const fmt of ACCEPTED_FORMATS) {
      expect(detail).toContain(fmt);
    }
  });

  test('too_large returns copy about splitting into smaller files, for any upload', () => {
    const body: UploadErrorBody = { code: 'too_large', message: 'original' };
    const result = classifyUploadError(body);
    expect(result.title).toBe('This file is too large to convert in one go.');
    expect(result.detail).toBe(
      'Split it into smaller files and convert each one separately.'
    );
  });

  test('a Notion page that is too large is told to split into subpages', () => {
    expect(classifyNotionTooLarge()).toEqual({
      title: 'This export is too large to convert in one go.',
      detail:
        'Split it into smaller Notion subpages and convert each one separately.',
    });
  });

  test('a saved setting over the field size limit shows its own message, not file copy', () => {
    const body: UploadErrorBody = {
      code: 'unknown',
      message:
        'A setting saved in this browser is too long to send with your upload. Open Settings, choose Reset to defaults, and upload again.',
    };
    expect(classifyUploadError(body)).toEqual({
      title:
        'A setting saved in this browser is too long to send with your upload. Open Settings, choose Reset to defaults, and upload again.',
    });
  });

  test('notion_unavailable returns copy about Notion having trouble', () => {
    const body: UploadErrorBody = {
      code: 'notion_unavailable',
      message: 'raw server text',
    };
    expect(classifyUploadError(body)).toEqual({
      title: 'Notion is having trouble right now.',
      detail: 'Try again in a minute.',
    });
  });

  test.each(NON_ENGLISH_LANGUAGES)(
    'a Notion page that is too large keeps its %s subpages copy',
    async (language) => {
      await i18n.changeLanguage(language);
      try {
        const title = i18n.getResource(
          language,
          'errors',
          'upload.too_large_notion.title'
        );
        const detail = i18n.getResource(
          language,
          'errors',
          'upload.too_large_notion.detail'
        );
        expect(typeof title).toBe('string');
        expect(classifyNotionTooLarge()).toEqual({ title, detail });
      } finally {
        await i18n.changeLanguage('en');
      }
    }
  );

  test('a German Notion page that is too large keeps the wording it had', async () => {
    await i18n.changeLanguage('de');
    try {
      expect(classifyNotionTooLarge()).toEqual({
        title: 'Dieser Export ist zu groß, um ihn auf einmal zu konvertieren.',
        detail:
          'Teile ihn in kleinere Notion-Unterseiten auf und konvertiere jede einzeln.',
      });
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  test('password_protected_pdf returns specific copy about removing the password', () => {
    const body: UploadErrorBody = {
      code: 'password_protected_pdf',
      message: 'original',
    };
    const result = classifyUploadError(body);
    expect(result.title).toMatch(/password/i);
  });

  test('invalid_markup returns specific copy about simplifying the block', () => {
    const body: UploadErrorBody = {
      code: 'invalid_markup',
      message: 'original',
    };
    const result = classifyUploadError(body);
    expect(result.title).toBe(
      "Part of this file has formatting we couldn't read."
    );
    expect(result.detail).toBe(
      'Open the source, remove or simplify the block that broke, and try again.'
    );
  });

  test('unknown falls back to the server message', () => {
    const body: UploadErrorBody = {
      code: 'unknown',
      message: 'Something broke.',
    };
    const result = classifyUploadError(body);
    expect(result.title).toBe('Something broke.');
  });

  test('ai_credits_exhausted returns reset copy without an add-credits prompt', () => {
    const body: UploadErrorBody = {
      code: 'ai_credits_exhausted',
      message: "You're out of AI credits.",
    };
    const result = classifyUploadError(body);
    expect(result.title).toBe("You're out of AI credits.");
    expect(result.detail).toMatch(/resets/i);
    expect(result.detail).not.toMatch(/add credits/i);
  });

  it('no_cards_generated says the photo was read and asks for one with more to study', () => {
    const body: UploadErrorBody = {
      code: 'no_cards_generated',
      message: 'raw server text',
    };
    expect(classifyUploadError(body)).toEqual({
      title: 'Read the photo, but found nothing in it to turn into cards.',
      detail: 'Try a photo with more to study.',
    });
  });

  it('malformed_notion names the unsupported database view and the two ways out', () => {
    const body: UploadErrorBody = {
      code: 'malformed_notion',
      message: 'raw server text',
    };
    const result = classifyUploadError(body);
    expect(result.title).toBe(
      "This Notion database uses a view we don't support yet."
    );
    expect(result.detail).toBe(
      'Convert the parent page, or switch the database to a different view and try again.'
    );
  });

  it('corrupted_apkg returns specific copy about re-exporting from Anki', () => {
    const body: UploadErrorBody = {
      code: 'corrupted_apkg',
      message: 'raw server text',
    };
    const result = classifyUploadError(body);
    expect(result.title).toBe('This .apkg file is damaged.');
    expect(result.detail).toBe(
      'Re-export it from Anki, or send it to support@2anki.net.'
    );
  });

  it('empty_export returns specific copy about checking page content', () => {
    const body: UploadErrorBody = {
      code: 'empty_export',
      message: 'raw server text',
    };
    const result = classifyUploadError(body);
    expect(result.title).toBe(
      'This export has no content we can turn into cards.'
    );
    expect(result.detail).toBe(
      'Check the page has text or toggle blocks, then export again.'
    );
  });

  test('empty message under an unknown code returns the parser-error spec copy', () => {
    const body: UploadErrorBody = { code: 'unknown', message: '' };
    const result = classifyUploadError(body);
    expect(result.title).toBe('Something broke while reading this file.');
    expect(result.detail).toBe(
      'Try again, or send the file to support@2anki.net so we can fix the parser.'
    );
  });

  it('claude_parse_failed returns the designer copy instead of falling through to UPLOAD_FALLBACK', () => {
    const body: UploadErrorBody = {
      code: 'claude_parse_failed',
      message: 'claude_parse_failed',
    };
    const result = classifyUploadError(body);
    expect(result.title).toBe('Something went wrong while making your cards.');
    expect(result.detail).toBe(
      'Try again. If it keeps happening, email support@2anki.net.'
    );
  });

  it('markdown_likely_lossy returns the Notion toggle-flatten copy', () => {
    const body: UploadErrorBody = {
      code: 'markdown_likely_lossy',
      message: 'raw server text',
    };
    const result = classifyUploadError(body);
    expect(result.title).toBe(
      'Notion Markdown exports flatten toggles. Re-export this page as HTML and the toggles become flashcards.'
    );
    expect(result.detail).toBeUndefined();
  });
});

describe('classifyUploadError — new error codes', () => {
  it('parser_crash returns the malformed-file copy', () => {
    const body: UploadErrorBody = { code: 'parser_crash', message: 'raw' };
    const result = classifyUploadError(body);
    expect(result.title).toBe("Couldn't read this file.");
    expect(result.detail).toContain('malformed or use a structure');
    expect(result.detail).toContain('support@2anki.net');
  });

  it('worker_timeout returns the time-budget copy', () => {
    const body: UploadErrorBody = { code: 'worker_timeout', message: 'raw' };
    const result = classifyUploadError(body);
    expect(result.title).toBe(
      'This conversion took longer than the time budget.'
    );
    expect(result.detail).toContain('smaller pieces');
  });

  it('notion_rate_limit returns the rate-limiting copy', () => {
    const body: UploadErrorBody = { code: 'notion_rate_limit', message: 'raw' };
    const result = classifyUploadError(body);
    expect(result.title).toBe('Notion is rate-limiting us right now.');
    expect(result.detail).toBe('Wait a minute and try again.');
  });

  it('notion_object_not_found returns the page-not-found copy', () => {
    const body: UploadErrorBody = {
      code: 'notion_object_not_found',
      message: 'raw',
    };
    const result = classifyUploadError(body);
    expect(result.title).toBe("We couldn't open that Notion page.");
    expect(result.detail).toContain('Share it with the 2anki integration');
  });

  it('apkg_too_large_for_anki returns the upload-limit copy', () => {
    const body: UploadErrorBody = {
      code: 'apkg_too_large_for_anki',
      message: 'raw',
    };
    const result = classifyUploadError(body);
    expect(result.title).toContain("Anki's upload limit");
    expect(result.detail).toContain('Anki desktop');
  });

  it('zip_invalid returns the zip-format copy', () => {
    const body: UploadErrorBody = { code: 'zip_invalid', message: 'raw' };
    const result = classifyUploadError(body);
    expect(result.title).toBe("Couldn't read this zip.");
    expect(result.detail).toContain('Markdown & CSV export');
  });

  it.each([
    [
      'zip_incomplete',
      'This zip is incomplete.',
      'still have been downloading',
    ],
    [
      'zip_too_large',
      'This upload is too large to process.',
      'smaller uploads',
    ],
  ] as const)('%s uses its own copy', (code, title, detail) => {
    const result = classifyUploadError({
      code,
      message: 'English server text',
    });
    expect(result.title).toBe(title);
    expect(result.detail).toContain(detail);
  });

  it('zip_damaged says the zip is damaged, not the unzip error', () => {
    const body: UploadErrorBody = {
      code: 'zip_damaged',
      message: 'English server text',
    };
    const result = classifyUploadError(body);
    expect(result).toEqual({
      title: 'Part of this zip is damaged.',
      detail: 'Download or zip the files again, then upload the new zip.',
    });
  });
});

describe('classifyUploadError — too_many_files', () => {
  const message =
    'Upload failed — that’s more than 21 files at once. Send them in smaller batches.';

  it('names the cap the server sent', () => {
    expect(
      classifyUploadError({ code: 'too_many_files', cap: 21, message })
    ).toEqual({
      title: "That's more than 21 files for one upload.",
      detail:
        'Put them in one ZIP and upload that, or send them in smaller batches.',
    });
  });

  it('keeps a title without a number when no cap came with it', () => {
    expect(classifyUploadError({ code: 'too_many_files', message })).toEqual({
      title: "That's more files than one upload takes.",
      detail:
        'Put them in one ZIP and upload that, or send them in smaller batches.',
    });
  });
});
