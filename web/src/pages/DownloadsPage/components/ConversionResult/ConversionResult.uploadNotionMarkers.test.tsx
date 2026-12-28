import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { ConversionResult } from './ConversionResult';

vi.mock('../../../../lib/analytics/track', () => ({ track: vi.fn() }));
vi.mock('../../../../lib/analytics/fireAnalyticsEvent', () => ({
  fireAnalyticsEvent: vi.fn(),
}));
vi.mock('../../hooks/useJobs', () => ({ default: vi.fn() }));

const TRUNCATED_REASON =
  'No cards in this deck yet. The free plan reads the first 100 blocks of a page, and they held no cards. Move your toggles to the top of the page, or upgrade to convert the whole page.';
const NOT_SHARED_REASON =
  "No cards in this deck yet. Part of this page lives on pages 2anki can't see, like the source of a synced block. Add 2anki to those pages in Notion's Connections menu, then convert again.";

describe.each([
  ['truncated', TRUNCATED_REASON, /reads the first 100 blocks/],
  ['not shared', NOT_SHARED_REASON, /lives on pages 2anki can't see/],
])(
  'an upload whose reason carries the %s Notion marker',
  (_name, reason, notionCopy) => {
    it('keeps the upload copy with no Notion pricing or sharing link', () => {
      render(
        <MemoryRouter>
          <ConversionResult
            variant="failed"
            title="notes.md"
            failureReason={reason}
            source="upload"
            onMapColumns={vi.fn()}
          />
        </MemoryRouter>
      );

      expect(screen.queryByText(notionCopy)).toBeNull();
      expect(
        screen.getByText(/No cards came out of this file/)
      ).toBeInTheDocument();
      expect(
        document.querySelector(
          'a[href="/pricing/?source=truncated-conversion"]'
        )
      ).toBeNull();
      expect(
        document.querySelector(
          'a[href="/documentation/start-here/connect-notion/"]'
        )
      ).toBeNull();
    });
  }
);
