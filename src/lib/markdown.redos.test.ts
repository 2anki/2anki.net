import { markdownToHTML, markdownToInlineHTML } from './markdown';

const LONG_TAG_NAME = 'a'.repeat(200_000);
const UNCLOSED_TAG = `<${LONG_TAG_NAME}`;
const GENEROUS_BOUND_MS = 2_000;

const timed = (render: () => string) => {
  const started = performance.now();
  const output = render();
  return { output, elapsedMs: performance.now() - started };
};

describe('markdown tag restore on an unclosed tag with a long name', () => {
  it('renders block markdown as escaped text in linear time', () => {
    const { output, elapsedMs } = timed(() => markdownToHTML(UNCLOSED_TAG));

    expect(output).toBe(`<p>&lt;${LONG_TAG_NAME}</p>\n`);
    expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
  });

  it('renders inline markdown as escaped text in linear time', () => {
    const { output, elapsedMs } = timed(() =>
      markdownToInlineHTML(UNCLOSED_TAG)
    );

    expect(output).toBe(`&lt;${LONG_TAG_NAME}`);
    expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
  });
});
