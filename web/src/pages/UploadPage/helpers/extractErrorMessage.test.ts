import { extractErrorMessage } from './extractErrorMessage';

function jsonResponse(body: object, status = 400): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function textResponse(body: string, status = 400): Response {
  return new Response(body, { status });
}

describe('extractErrorMessage', () => {
  test('extracts message from JSON response body', async () => {
    const response = jsonResponse({ message: 'No active subscription.' });
    const result = await extractErrorMessage(response);
    expect(result.message).toBe('No active subscription.');
  });

  test('extracts code from JSON response body when present', async () => {
    const response = jsonResponse({
      code: 'too_large',
      message: 'File too big.',
    });
    const result = await extractErrorMessage(response);
    expect(result.code).toBe('too_large');
    expect(result.message).toBe('File too big.');
  });

  test('keeps the ai_provider_unavailable code on the 409 refusal, so the form words it locally', async () => {
    const result = await extractErrorMessage(
      jsonResponse(
        { code: 'ai_provider_unavailable', message: 'Server English.' },
        409
      )
    );
    expect(result).toEqual({
      code: 'ai_provider_unavailable',
      message: 'Server English.',
    });
  });

  test.each([true, false])(
    'carries whether the session is signed in (%s) on a refused resend, and drops a malformed value',
    async (signedIn) => {
      const carried = await extractErrorMessage(
        jsonResponse(
          { code: 'owner_changed', message: 'Refused.', signed_in: signedIn },
          409
        )
      );
      expect(carried).toEqual({
        code: 'owner_changed',
        message: 'Refused.',
        signed_in: signedIn,
      });

      const dropped = await extractErrorMessage(
        jsonResponse(
          { code: 'owner_changed', message: 'Refused.', signed_in: 'yes' },
          409
        )
      );
      expect(dropped).not.toHaveProperty('signed_in');
    }
  );

  test('carries a well-formed reading and drops a malformed one', async () => {
    const reading = {
      kind: 'document',
      words: 12,
      headings: 1,
      listItems: 0,
      tables: 0,
      toggles: 0,
      images: 0,
    };
    const good = await extractErrorMessage(
      jsonResponse({ code: 'empty_export', message: 'No cards.', reading })
    );
    expect(good.reading).toEqual(reading);

    const bad = await extractErrorMessage(
      jsonResponse({
        code: 'empty_export',
        message: 'No cards.',
        reading: { kind: 'document', words: 'many' },
      })
    );
    expect(bad.reading).toBeUndefined();
  });

  test('carries well-formed rescue candidates and drops malformed ones', async () => {
    const result = await extractErrorMessage(
      jsonResponse({
        code: 'empty_export',
        message: 'No cards.',
        rescue: [
          { rule: 'heading', cards: 14 },
          { rule: 'nope', cards: 1 },
        ],
      })
    );
    expect(result.rescue).toEqual([{ rule: 'heading', cards: 14 }]);

    const none = await extractErrorMessage(
      jsonResponse({ code: 'empty_export', message: 'No cards.', rescue: [] })
    );
    expect(none.rescue).toBeUndefined();
  });

  test('defaults code to unknown when JSON has no code field', async () => {
    const response = jsonResponse({ message: 'No active subscription.' });
    const result = await extractErrorMessage(response);
    expect(result.code).toBe('unknown');
  });

  test('extracts code=unsupported_format when server sends that code', async () => {
    const response = jsonResponse({
      code: 'unsupported_format',
      message: "This file type isn't supported. Use .zip, .html, .md, or .csv.",
    });
    const result = await extractErrorMessage(response);
    expect(result.code).toBe('unsupported_format');
    expect(result.message).toContain('.zip');
  });

  test('preserves empty_reason so the sync empty-deck copy can match the cause', async () => {
    const response = jsonResponse({
      code: 'empty_export',
      message: 'No cards were found in this file.',
      empty_reason: 'all_filtered',
    });
    const result = await extractErrorMessage(response);
    expect(result.code).toBe('empty_export');
    expect(result.empty_reason).toBe('all_filtered');
  });

  test('passes the ai_credits_exhausted code through so its copy is reachable', async () => {
    const response = jsonResponse({
      code: 'ai_credits_exhausted',
      message: "You're out of AI credits.",
    });
    const result = await extractErrorMessage(response);
    expect(result.code).toBe('ai_credits_exhausted');
  });

  test('passes the no_cards_generated code from an image drop through so its copy is reachable', async () => {
    const response = jsonResponse(
      {
        code: 'no_cards_generated',
        message:
          'Read the photo, but found nothing in it to turn into cards. Try a photo with more to study.',
      },
      422
    );
    const result = await extractErrorMessage(response);
    expect(result.code).toBe('no_cards_generated');
  });

  test('strips HTML tags from plain-text error response', async () => {
    const response = textResponse(
      '<p>Could not create a deck using your file</p>'
    );
    const result = await extractErrorMessage(response);
    expect(result.message).toBe('Could not create a deck using your file');
  });

  test('code is unknown for plain text response', async () => {
    const response = textResponse('Something broke on our end');
    const result = await extractErrorMessage(response);
    expect(result.code).toBe('unknown');
  });

  test('strips rich HTML with links from error response', async () => {
    const html =
      '<div class="info">Could not create a deck using your file(s) and rules. Make sure to at least create on valid toggle or verify your <a href="/upload?view=template">settings</a>.</div>';
    const response = textResponse(html);
    const result = await extractErrorMessage(response);
    expect(result.message).toBe(
      'Could not create a deck using your file(s) and rules. Make sure to at least create on valid toggle or verify your settings.'
    );
  });

  test('returns fallback for empty response body', async () => {
    const response = textResponse('');
    const result = await extractErrorMessage(response);
    expect(result.message).toMatch(/server rejected the upload/i);
  });

  test('returns fallback for very long response body', async () => {
    const response = textResponse('x'.repeat(600));
    const result = await extractErrorMessage(response);
    expect(result.message).toMatch(/server rejected the upload/i);
  });

  test('returns plain text when response is not JSON', async () => {
    const response = textResponse('Something broke on our end');
    const result = await extractErrorMessage(response);
    expect(result.message).toBe('Something broke on our end');
  });
});

describe('extractErrorMessage — answers the page translates', () => {
  test('reads a retired page range answer as an unknown error with its sentence', async () => {
    const result = await extractErrorMessage(
      jsonResponse({
        code: 'pdf_page_range',
        message: "'30-12' goes backwards.",
        page_range: {
          reason: 'backwards',
          part: '30-12',
          lower: 12,
          upper: 30,
        },
      })
    );
    expect(result).toEqual({
      code: 'unknown',
      message: "'30-12' goes backwards.",
    });
  });

  test('keeps the setting an over-long answer names', async () => {
    const result = await extractErrorMessage(
      jsonResponse({
        code: 'setting_too_long',
        message: 'Your saved deck name is too long.',
        setting: 'deck_name',
      })
    );
    expect(result).toMatchObject({
      code: 'setting_too_long',
      setting: 'deck_name',
    });
  });

  test('drops a setting it does not know', async () => {
    const result = await extractErrorMessage(
      jsonResponse({ code: 'setting_too_long', message: 'x', setting: 'theme' })
    );
    expect(result).not.toHaveProperty('setting');
  });

  test('keeps the file cap a too-many-files answer names', async () => {
    const result = await extractErrorMessage(
      jsonResponse({
        code: 'too_many_files',
        cap: 21,
        message:
          'Upload failed — that’s more than 21 files at once. Send them in smaller batches.',
      })
    );
    expect(result).toMatchObject({ code: 'too_many_files', cap: 21 });
  });

  test.each([0, -3, 2.5, '21', null])(
    'drops a file cap that is not a positive whole number (%s)',
    async (cap) => {
      const result = await extractErrorMessage(
        jsonResponse({ code: 'too_many_files', cap, message: 'x' })
      );
      expect(result).not.toHaveProperty('cap');
    }
  );
});
