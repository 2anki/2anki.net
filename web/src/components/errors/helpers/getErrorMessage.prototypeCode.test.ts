import { describe, expect, it } from 'vitest';
import '../../../lib/i18n';
import enErrors from '../../../lib/i18n/locales/en/errors.json';
import type { UploadErrorBody } from '../../../types/UploadErrorBody';
import { classifyError, classifyUploadError } from './getErrorMessage';

function bodyWithCode(code: string, message: string): UploadErrorBody {
  return { code, message } as unknown as UploadErrorBody;
}

describe('classifyUploadError with a code that names an Object.prototype key', () => {
  it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty'])(
    'falls back to the generic upload message for code %s',
    (code) => {
      expect(classifyUploadError(bodyWithCode(code, ''))).toEqual({
        title: enErrors.messages.uploadFallback.title,
        detail: enErrors.messages.uploadFallback.detail,
      });
    }
  );

  it('keeps a short server message for an unknown code rather than a blank', () => {
    expect(
      classifyUploadError(bodyWithCode('toString', 'No cards found.'))
    ).toEqual({ title: 'No cards found.' });
  });
});

describe('classifyError with a code that names an Object.prototype key', () => {
  it('does not treat toString as a Notion code', () => {
    const error = Object.assign(new Error(''), {
      code: 'toString',
      status: 503,
    });
    expect(classifyError(error).title).toBe(enErrors.messages.fallback.title);
  });
});
