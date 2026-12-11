import { describe, expect, it, vi } from 'vitest';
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

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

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

function renderHostilePage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <HelmetProvider>
        <MemoryRouter initialEntries={[`/answers/${HOSTILE_SLUG}`]}>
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
  it('keeps a closing script tag in the article and FAQ inert', () => {
    renderHostilePage();
    const reparsed = reparseRenderedDocument();

    expect(reparsed.structuredData).toEqual([
      JSON.parse(buildArticleJsonLd(hostileConfig)),
      JSON.parse(buildFaqJsonLd(hostileConfig) ?? ''),
    ]);
    expect(reparsed.structuredData[0]).toMatchObject({
      headline: `Title ${SCRIPT_BREAKOUT}`,
    });
    expect(reparsed.otherScriptCount).toBe(liveScriptCount() - 2);
    expect(reparsed.elementCount).toBe(liveElementCount());
  });

  it.each([
    ['article', () => buildArticleJsonLd(hostileConfig)],
    ['FAQ', () => buildFaqJsonLd(hostileConfig) ?? ''],
  ])('serialises the %s without markup characters', (_name, build) => {
    expect(scriptUnsafeCharactersIn(build())).toEqual([]);
  });
});
