import { render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { canonicalUrl } from '../../lib/seo/canonicalUrl';
import {
  canonicalHrefs,
  withPrerenderedCanonical,
} from '../../test/prerenderedCanonical';
import { PrintPage } from './PrintPage';

describe('PrintPage canonical', () => {
  withPrerenderedCanonical(canonicalUrl('/app'));

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('offline')))
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('owns one canonical, the print URL, over a stale prerendered one', () => {
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter>
          <PrintPage />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(canonicalHrefs()).toEqual(['https://2anki.net/print/']);
  });
});
