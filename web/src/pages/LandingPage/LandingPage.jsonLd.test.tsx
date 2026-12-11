import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import LandingPage from './LandingPage';
import markdownCopy from './copy/markdown';
import { buildFaqJsonLd } from './landingJsonLd';
import {
  SCRIPT_BREAKOUT,
  liveElementCount,
  liveScriptCount,
  reparseRenderedDocument,
  scriptUnsafeCharactersIn,
} from '../../test/structuredDataScripts';
import { VISITOR_CASES, type VisitorState } from '../../test/visitorStates';

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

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

const hostileCopy = {
  ...markdownCopy,
  faqs: [{ q: `Question ${SCRIPT_BREAKOUT}`, a: `Answer ${SCRIPT_BREAKOUT}` }],
};

function renderLandingPage(query: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter initialEntries={[`${hostileCopy.pathname}${query}`]}>
      <QueryClientProvider client={queryClient}>
        <HelmetProvider>
          <LandingPage copy={hostileCopy} setErrorMessage={vi.fn()} />
        </HelmetProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe('LandingPage FAQ structured data', () => {
  beforeEach(() => {
    mockUserLocals = undefined;
    mockCardUsage = null;
  });

  it.each(VISITOR_CASES)(
    'keeps a closing script tag in an FAQ answer inert for %s on %s',
    (_visitor, _arrival, query, state) => {
      mockUserLocals = state.userLocals;
      mockCardUsage = state.cardUsage;
      renderLandingPage(query);
      const reparsed = reparseRenderedDocument();

      expect(reparsed.structuredData).toEqual([
        {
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
        },
      ]);
      expect(reparsed.otherScriptCount).toBe(liveScriptCount() - 1);
      expect(reparsed.elementCount).toBe(liveElementCount());
    }
  );

  it('serialises the FAQ without markup characters', () => {
    const json = buildFaqJsonLd(hostileCopy.faqs);
    expect(scriptUnsafeCharactersIn(json ?? '')).toEqual([]);
    expect(JSON.parse(json ?? '')).toMatchObject({ '@type': 'FAQPage' });
  });
});
