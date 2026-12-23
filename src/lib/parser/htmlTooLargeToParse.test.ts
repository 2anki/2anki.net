import {
  HEAP_BYTES_PER_ELEMENT,
  HEAP_BYTES_PER_TEXT_CHARACTER,
  HtmlTooLargeToParseError,
  MAX_PARSE_HEAP_BYTES,
  estimateParseHeapBytes,
  isHtmlTooLargeToParseError,
  refuseHtmlTooLargeToParse,
} from './htmlTooLargeToParse';

const ELEMENT_COST = HEAP_BYTES_PER_ELEMENT + HEAP_BYTES_PER_TEXT_CHARACTER;

function elements(count: number): string {
  return '<b>x</b>'.repeat(count);
}

function tableRows(count: number): string {
  const notes = 'Notes on the term, written out as a sentence or two. '.repeat(
    4
  );
  return Array.from(
    { length: count },
    (_, n) => `<tr><td>Term ${n}</td><td>${notes}</td></tr>`
  ).join('');
}

describe('estimateParseHeapBytes', () => {
  it.each([
    ['<p>one</p><p>two</p>', 2, 6],
    ['<br><img src="a.png"/><hr />', 3, 0],
    ['a &lt; b, </p> and <!-- c -->', 0, 15],
    ['<!DOCTYPE html><html><body><div class="x">y</div></body></html>', 3, 1],
    ['plain text', 0, 10],
    ['text then <b unclosed', 0, 21],
  ])(
    'charges %s for %i elements and %i text characters',
    (html, elementCount, textCharacters) => {
      expect(estimateParseHeapBytes(html, Infinity)).toBe(
        elementCount * HEAP_BYTES_PER_ELEMENT +
          textCharacters * HEAP_BYTES_PER_TEXT_CHARACTER
      );
    }
  );

  it('stops scanning once it is past the limit', () => {
    const estimate = estimateParseHeapBytes(elements(1_000), ELEMENT_COST * 10);

    expect(estimate).toBeGreaterThan(ELEMENT_COST * 10);
    expect(estimate).toBeLessThanOrEqual(ELEMENT_COST * 11);
  });
});

describe('refuseHtmlTooLargeToParse', () => {
  it('lets a page at the limit through', () => {
    const atTheLimit = elements(
      Math.floor(MAX_PARSE_HEAP_BYTES / ELEMENT_COST)
    );

    expect(() => refuseHtmlTooLargeToParse(atTheLimit)).not.toThrow();
  });

  it('refuses a page one element over the limit', () => {
    const overTheLimit = elements(
      Math.floor(MAX_PARSE_HEAP_BYTES / ELEMENT_COST) + 1
    );
    const refusal = (() => {
      try {
        refuseHtmlTooLargeToParse(overTheLimit);
      } catch (error) {
        return error;
      }
      return null;
    })();

    expect(refusal).toBeInstanceOf(HtmlTooLargeToParseError);
    expect(refusal).toMatchObject({
      name: 'HtmlTooLargeToParseError',
      message: `html_too_large_to_parse: estimated parse heap over ${MAX_PARSE_HEAP_BYTES} bytes`,
    });
  });

  it('lets through a 500,000 element page with little text', () => {
    expect(() => refuseHtmlTooLargeToParse(elements(500_000))).not.toThrow();
  });

  it('refuses a 474,000 element table of rows with notes', () => {
    const table = `<table><tbody>${tableRows(158_000)}</tbody></table>`;
    expect(table.length).toBeGreaterThan(38_000_000);

    expect(() => refuseHtmlTooLargeToParse(table)).toThrow(
      HtmlTooLargeToParseError
    );
  });

  it('lets through a 36 MB table that converts in the 1 GB child', () => {
    const table = `<table><tbody>${tableRows(142_000)}</tbody></table>`;
    expect(table.length).toBeGreaterThan(34_000_000);

    expect(() => refuseHtmlTooLargeToParse(table)).not.toThrow();
  });

  it('lets a long page of text with few tags through', () => {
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
