import { vi } from 'vitest';
import {
  expandCompactDeckInfo,
  generateDeckInfo,
  rewriteAudioAnchors,
} from './ClaudeService';
import {
  isHtmlNestedTooDeeplyError,
  tallyMarkupUpToLimit,
} from '../parser/htmlTooLargeToParse';
import {
  pageNestedTooDeeply,
  pageOverTagWork,
} from '../../test/fakes/nestedHtml';

const { mockStreamFn } = vi.hoisted(() => ({ mockStreamFn: vi.fn() }));

vi.mock('@anthropic-ai/sdk', async () => ({
  ...(await vi.importActual<typeof import('@anthropic-ai/sdk')>(
    '@anthropic-ai/sdk'
  )),
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return { messages: { stream: mockStreamFn } };
  }),
}));

function failureOf(read: () => unknown): unknown {
  try {
    return read();
  } catch (error) {
    return error;
  }
}

describe('a card Claude wrote nested too deeply', () => {
  it.each([
    ['front', { q: pageNestedTooDeeply(), a: 'Answer' }],
    ['back', { q: 'Question', a: pageNestedTooDeeply() }],
  ])('is refused for its %s', (_side, card) => {
    const failure = failureOf(() =>
      expandCompactDeckInfo([{ deck: 'Deck', cards: [card] }], [], null)
    );

    expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
  });

  it('is refused when its audio links are read', () => {
    const failure = failureOf(() => rewriteAudioAnchors(pageNestedTooDeeply()));

    expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
  });
});

describe('generateDeckInfo on a page nested too deeply', () => {
  it.each([
    ['text', undefined],
    ['page images', { pdfImageFallback: { workspaceDir: '/nonexistent' } }],
  ])(
    'refuses it before asking Claude, from its %s',
    async (_label, options) => {
      const failure = await generateDeckInfo(
        pageNestedTooDeeply(),
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        options as Parameters<typeof generateDeckInfo>[7]
      ).catch((error: unknown) => error);

      expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
      expect(mockStreamFn).not.toHaveBeenCalled();
    }
  );

  it('refuses headings that nest too deeply only once the page is written out', async () => {
    const html =
      '<h1>Title</h1><p>text</p><form><math><mtext></form><form><mglyph><xmp></math><h2>h</h2>' +
      '<div>'.repeat(5000) +
      'x</xmp></mglyph></form></mtext></math></form>';
    expect(tallyMarkupUpToLimit(html).deepestLevel).toBeLessThan(20);

    const failure = await generateDeckInfo(
      html,
      [],
      undefined,
      undefined,
      'heading-driven'
    ).catch((error: unknown) => error);

    expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
    expect(mockStreamFn).not.toHaveBeenCalled();
  });
});

describe('generateDeckInfo on a page over the tag work limit', () => {
  it.each([
    ['text', undefined],
    ['page images', { pdfImageFallback: { workspaceDir: '/nonexistent' } }],
  ])(
    'refuses it before asking Claude, from its %s',
    async (_label, options) => {
      const failure = await generateDeckInfo(
        pageOverTagWork(),
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        options as Parameters<typeof generateDeckInfo>[7]
      ).catch((error: unknown) => error);

      expect(isHtmlNestedTooDeeplyError(failure)).toBe(true);
      expect(mockStreamFn).not.toHaveBeenCalled();
    }
  );
});
