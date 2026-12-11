import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import AnswersPage from './AnswersPage';
import { ANSWERS_PAGES } from './answersConfig';
import { buildArticleJsonLd, buildFaqJsonLd } from './answersJsonLd';
import {
  SCRIPT_BREAKOUT,
  liveElementCount,
  liveScriptCount,
  reparseRenderedDocument,
  scriptUnsafeCharactersIn,
} from '../../test/structuredDataScripts';
import { VISITOR_CASES, type VisitorState } from '../../test/visitorStates';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

let mockUserLocals: unknown = undefined;
vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({
    data: mockUserLocals,
    isLoading: false,
    isError: false,
  }),
}));

let mockCardUsage: VisitorState['cardUsage'] = null;
vi.mock('../../lib/hooks/useCardUsage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/hooks/useCardUsage')>()),
  useCardUsage: () => mockCardUsage,
}));

const HOSTILE_SLUG = 'word-to-anki';

vi.mock('./answersConfig', async (importOriginal) => {
  const original = await importOriginal<typeof import('./answersConfig')>();
  const { SCRIPT_BREAKOUT: breakout } =
    await import('../../test/structuredDataScripts');
  const base = original.ANSWERS_PAGES.get('word-to-anki')!;
  return {
    ...original,
    ANSWERS_PAGES: new Map([
      [
        'word-to-anki',
        {
          ...base,
          title: `Title ${breakout}`,
          description: `Description ${breakout}`,
          sections: [{ ...base.sections[0], body: `Body ${breakout}` }],
          faqs: [{ q: `Question ${breakout}`, a: `Answer ${breakout}` }],
        },
      ],
    ]),
  };
});

const hostileConfig = ANSWERS_PAGES.get(HOSTILE_SLUG)!;

function renderHostilePage(query: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <HelmetProvider>
        <MemoryRouter initialEntries={[`/answers/${HOSTILE_SLUG}${query}`]}>
          <Routes>
            <Route
              path="/answers/:slug"
              element={<AnswersPage setErrorMessage={vi.fn()} />}
            />
          </Routes>
        </MemoryRouter>
      </HelmetProvider>
    </QueryClientProvider>
  );
}

describe('AnswersPage structured data', () => {
  beforeEach(() => {
    mockUserLocals = undefined;
    mockCardUsage = null;
  });

  it.each(VISITOR_CASES)(
    'keeps a closing script tag in the article and FAQ inert for %s on %s',
    (_visitor, _arrival, query, state) => {
      mockUserLocals = state.userLocals;
      mockCardUsage = state.cardUsage;
      renderHostilePage(query);
      const reparsed = reparseRenderedDocument();

      expect(reparsed.structuredData).toHaveLength(2);
      expect(reparsed.structuredData[0]).toMatchObject({
        '@type': 'Article',
        headline: `Title ${SCRIPT_BREAKOUT}`,
        description: `Description ${SCRIPT_BREAKOUT}`,
        articleBody: `Body ${SCRIPT_BREAKOUT}`,
      });
      expect(reparsed.structuredData[1]).toEqual({
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: [
          {
            '@type': 'Question',
            name: `Question ${SCRIPT_BREAKOUT}`,
            acceptedAnswer: {
              '@type': 'Answer',
              text: `Answer ${SCRIPT_BREAKOUT}`,
            },
          },
        ],
      });
      expect(reparsed.otherScriptCount).toBe(liveScriptCount() - 2);
      expect(reparsed.elementCount).toBe(liveElementCount());
    }
  );

  it.each([
    ['article', () => buildArticleJsonLd(hostileConfig)],
    ['FAQ', () => buildFaqJsonLd(hostileConfig) ?? ''],
  ])('serialises the %s without markup characters', (_name, build) => {
    expect(scriptUnsafeCharactersIn(build())).toEqual([]);
  });
});
