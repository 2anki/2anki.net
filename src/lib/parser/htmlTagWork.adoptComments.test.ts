import {
  isHtmlFitToReadInProcess,
  tallyMarkupUpToLimit,
} from './htmlTooLargeToParse';

function commentsAdoptedOutOfFormatting(child: string, children: number) {
  return `<!doctype html><html><body><b><div>${child.repeat(children)}</b></div></body></html>`;
}

describe.each([
  ['comments', '<!---->'],
  ['comments between runs of text', 'a<!---->'],
])('a block of %s that formatting closes across', (_label, child) => {
  it('is charged for every child moved out of the block', () => {
    const children = 2000;
    const tally = tallyMarkupUpToLimit(
      commentsAdoptedOutOfFormatting(child, children)
    );

    expect(tally.tagWork).toBeGreaterThan((children * (children - 1)) / 2);
  });

  it('is refused past the tag work limit', () => {
    expect(
      isHtmlFitToReadInProcess(commentsAdoptedOutOfFormatting(child, 80_000))
    ).toBe(false);
  });
});
