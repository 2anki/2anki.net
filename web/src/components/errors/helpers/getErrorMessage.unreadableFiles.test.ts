import { describe, expect, it } from 'vitest';
import '../../../lib/i18n';
import { classifyUploadError } from './getErrorMessage';

describe('classifyUploadError for files the server cannot read, in English', () => {
  it('shows client copy for an unreadable PDF instead of the server text', () => {
    const result = classifyUploadError({
      code: 'pdf_processing_failed',
      message:
        'We could not read this PDF. It may be corrupted, password-protected, or an unsupported variant.',
    });

    expect(result.title).toBe("We couldn't read this PDF.");
    expect(result.detail).toBe(
      'It may be damaged, password-protected, or an unsupported variant. Export the PDF again or split it into smaller files.'
    );
  });

  it('shows client copy for an unreadable .docx instead of the server text', () => {
    const result = classifyUploadError({
      code: 'docx_processing_failed',
      message:
        "We couldn't read this .docx. It may have been renamed from another format.",
    });

    expect(result.title).toBe("We couldn't read this .docx.");
    expect(result.detail).toBe(
      'It may have been renamed from another format. Export it again from Word or Google Docs.'
    );
  });
});
