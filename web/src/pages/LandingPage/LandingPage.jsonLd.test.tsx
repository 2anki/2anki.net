import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({ data: undefined, isLoading: false }),
}));

const hostileCopy = {
  ...markdownCopy,
  faqs: [{ q: `Question ${SCRIPT_BREAKOUT}`, a: `Answer ${SCRIPT_BREAKOUT}` }],
};

function renderLandingPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <HelmetProvider>
          <LandingPage copy={hostileCopy} setErrorMessage={vi.fn()} />
        </HelmetProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe('LandingPage FAQ structured data', () => {
  it('keeps a closing script tag in an FAQ answer inert', () => {
    renderLandingPage();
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
  });

  it('serialises the FAQ without markup characters', () => {
    const json = buildFaqJsonLd(hostileCopy.faqs);
    expect(scriptUnsafeCharactersIn(json ?? '')).toEqual([]);
    expect(JSON.parse(json ?? '')).toMatchObject({ '@type': 'FAQPage' });
  });
});
