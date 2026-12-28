import { vi } from 'vitest';
import { generateDeckInfo } from './ClaudeService';
import { isHtmlNestedTooDeeplyError } from '../parser/htmlTooLargeToParse';
import { pageNestedTooDeeply } from '../../test/fakes/nestedHtml';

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
});
