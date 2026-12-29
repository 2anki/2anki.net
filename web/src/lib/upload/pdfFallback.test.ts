// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  forgetPdfFallback,
  mayNeedPdfQuestion,
  parsePdfFallbackHeader,
  readPdfChoicePrompt,
  readRememberedPdfFallback,
  rememberPdfFallback,
  visitorPdfFallback,
  recordPdfPagePairsChoice,
  forgetPdfPagePairsChoice,
} from './pdfFallback';

describe('visitor PDF layout', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it.each([
    { saved: null, chosen: false, layout: 'pairs' },
    { saved: 'false', chosen: false, layout: 'pairs' },
    { saved: 'true', chosen: false, layout: 'pairs' },
    { saved: 'true', chosen: true, layout: 'pairs' },
    { saved: 'false', chosen: true, layout: 'single' },
    { saved: 'toString', chosen: true, layout: 'pairs' },
  ])(
    'makes $layout when page pairs is saved as $saved and chosen is $chosen',
    ({ saved, chosen, layout }) => {
      if (saved != null) localStorage.setItem('pdf-page-pairs', saved);
      if (chosen) recordPdfPagePairsChoice();
      expect(visitorPdfFallback()).toBe(layout);
    }
  );

  it('makes two pages per card again once the choice is forgotten', () => {
    localStorage.setItem('pdf-page-pairs', 'false');
    recordPdfPagePairsChoice();

    forgetPdfPagePairsChoice();

    expect(visitorPdfFallback()).toBe('pairs');
  });
});

describe('remembered PDF choice', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('remembers a choice and forgets it again', () => {
    expect(readRememberedPdfFallback()).toBeNull();
    rememberPdfFallback('single');
    expect(readRememberedPdfFallback()).toBe('single');
    forgetPdfFallback();
    expect(readRememberedPdfFallback()).toBeNull();
  });

  it('ignores anything but the two modes', () => {
    localStorage.setItem('pdf-fallback', 'ask');
    expect(readRememberedPdfFallback()).toBeNull();
    localStorage.setItem('pdf-fallback', 'toString');
    expect(readRememberedPdfFallback()).toBeNull();
  });
});

describe('readPdfChoicePrompt', () => {
  it('reads the 409 body', () => {
    expect(
      readPdfChoicePrompt({
        code: 'choose_pdf_mode',
        reason: 'no_text',
        page_count: 14,
      })
    ).toEqual({ reason: 'no_text', pageCount: 14 });
  });

  it.each([
    null,
    'x',
    { code: 'unknown' },
    { code: 'choose_pdf_mode', reason: 'weird' },
  ])('answers null for %j', (body) => {
    expect(readPdfChoicePrompt(body)).toBeNull();
  });
});

describe('small helpers', () => {
  it('parses the response header', () => {
    expect(parsePdfFallbackHeader('pairs')).toBe('pairs');
    expect(parsePdfFallbackHeader('single')).toBe('single');
    expect(parsePdfFallbackHeader('x')).toBeNull();
    expect(parsePdfFallbackHeader(null)).toBeNull();
  });

  it('asks only for PDFs and zips', () => {
    expect(mayNeedPdfQuestion([new File(['x'], 'a.PDF')])).toBe(true);
    expect(mayNeedPdfQuestion([new File(['x'], 'a.zip')])).toBe(true);
    expect(mayNeedPdfQuestion([new File(['x'], 'a.md')])).toBe(false);
  });
});
