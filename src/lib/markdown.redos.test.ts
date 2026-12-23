import { markdownToHTML, markdownToInlineHTML } from './markdown';
import { markConnectorStyledTags } from './markdown/connectorStyledTags';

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

describe('connector styled tag marking on hostile input', () => {
  it('marks many unclosed styled tags in linear time', () => {
    const input = '<div style="x"'.repeat(20_000);
    const { output, elapsedMs } = timed(() =>
      markdownToHTML(markConnectorStyledTags(input))
    );

    expect(output).toBe(
      `<p>${'&lt;div style=&quot;x&quot;'.repeat(20_000)}</p>\n`
    );
    expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
  });

  it('renders an unterminated marker run in linear time', () => {
    const input = `\uE000${'ab'.repeat(100_000)}`;
    const { output, elapsedMs } = timed(() => markdownToHTML(input));

    expect(output).toBe(`<p>${input}</p>\n`);
    expect(elapsedMs).toBeLessThan(GENEROUS_BOUND_MS);
  });
});
