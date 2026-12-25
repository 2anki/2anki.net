import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { ConversionResult } from './ConversionResult';

vi.mock('../../../../lib/analytics/track', () => ({ track: vi.fn() }));
vi.mock('../../../../lib/analytics/fireAnalyticsEvent', () => ({
  fireAnalyticsEvent: vi.fn(),
}));
vi.mock('../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ startPassCheckout: vi.fn() }),
}));
vi.mock('../../../../lib/backend/startUnlimitedUpgrade', () => ({
  startUnlimitedUpgrade: vi.fn(),
}));
vi.mock('../../hooks/useJobs', () => ({ default: vi.fn() }));

describe('ConversionResult — unreadable mind map job reason', () => {
  it.each([
    'This Brainstorms file is missing its nodes. Export the map again from Brainstorms using the JSON export option, then upload the new file.',
    "Couldn't find an outline in this OPML file. Export the mind map again as OPML and upload the new file.",
  ])('shows the stored reason to the user: %s', (reason) => {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="A mind map"
          failureReason={reason}
          source="upload"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(screen.getByText(reason)).toBeInTheDocument();
  });
});
