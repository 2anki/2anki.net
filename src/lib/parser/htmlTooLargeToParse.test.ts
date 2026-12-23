import {
  HtmlTooLargeToParseError,
  MAX_PARSABLE_HTML_ELEMENTS,
  countOpeningTags,
  isHtmlTooLargeToParseError,
  refuseHtmlTooLargeToParse,
} from './htmlTooLargeToParse';

function elements(count: number): string {
  return '<b>x</b>'.repeat(count);
}

describe('countOpeningTags', () => {
  it.each([
    ['<p>one</p><p>two</p>', 2],
    ['<br><img src="a.png"/><hr />', 3],
    ['a < b and 3<4, </p> and <!-- c -->', 0],
    ['<!DOCTYPE html><html><body><div class="x">y</div></body></html>', 3],
  ])('counts the opening tags in %s', (html, expected) => {
    expect(countOpeningTags(html, Infinity)).toBe(expected);
  });

  it('stops counting once it is past the limit', () => {
    expect(countOpeningTags(elements(1_000), 10)).toBe(11);
  });
});

describe('refuseHtmlTooLargeToParse', () => {
  it('lets a page at the limit through', () => {
    expect(() =>
      refuseHtmlTooLargeToParse(elements(MAX_PARSABLE_HTML_ELEMENTS))
    ).not.toThrow();
  });

  it('refuses a page one element over the limit', () => {
    const refusal = (() => {
      try {
        refuseHtmlTooLargeToParse(elements(MAX_PARSABLE_HTML_ELEMENTS + 1));
      } catch (error) {
        return error;
      }
      return null;
    })();

    expect(refusal).toBeInstanceOf(HtmlTooLargeToParseError);
    expect(refusal).toMatchObject({
      name: 'HtmlTooLargeToParseError',
      message: `html_too_large_to_parse: over ${MAX_PARSABLE_HTML_ELEMENTS} elements`,
    });
  });

  it('lets a long page of text with few tags through, whatever its bytes', () => {
    const prose = `<p>${'plain prose. '.repeat(3_000_000)}</p>`;

    expect(() => refuseHtmlTooLargeToParse(prose)).not.toThrow();
  });
});

describe('isHtmlTooLargeToParseError', () => {
  it('matches the refusal by name, as the worker passes it to the parent', () => {
    const rebuilt = Object.assign(new Error('html_too_large_to_parse'), {
      name: 'HtmlTooLargeToParseError',
    });

    expect(isHtmlTooLargeToParseError(rebuilt)).toBe(true);
    expect(isHtmlTooLargeToParseError(new Error('other'))).toBe(false);
    expect(isHtmlTooLargeToParseError('HtmlTooLargeToParseError')).toBe(false);
  });
});
