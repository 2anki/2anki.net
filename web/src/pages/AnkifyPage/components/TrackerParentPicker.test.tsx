import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi } from 'vitest';

import TrackerParentPicker from './TrackerParentPicker';
import { Backend } from '../../../lib/backend/Backend';

describe('TrackerParentPicker', () => {
  it('marks the selected page with a hidden check icon, not a glyph', async () => {
    const backend = {
      searchTopLevelPages: vi.fn(async () => [
        { id: 'p1', object: 'page', title: 'Biology', url: 'https://n/p1' },
      ]),
    } as unknown as Backend;
    render(
      <TrackerParentPicker
        backend={backend}
        suggestedPageId="p1"
        busy={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    const row = await screen.findByRole('button', { name: /biology/i });
    expect(row.textContent).not.toContain('✓');
    expect(row.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('shows plain copy, not the raw error, when the search fails', async () => {
    const backend = {
      searchTopLevelPages: vi.fn(async () => {
        throw new Error('upstream 502 raw detail');
      }),
    } as unknown as Backend;
    render(
      <TrackerParentPicker
        backend={backend}
        busy={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(
      await screen.findByText(/couldn't load your notion pages/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(/upstream 502/i)).toBeNull();
  });
});

describe('TrackerParentPicker Hotjar suppression', () => {
  it('suppresses Notion page titles from Hotjar recordings', async () => {
    const backend = {
      searchTopLevelPages: vi.fn(async () => [
        {
          id: 'p1',
          object: 'page',
          title: 'synthetic-notes',
          url: 'https://n/p1',
        },
      ]),
    } as unknown as Backend;
    render(
      <TrackerParentPicker
        backend={backend}
        busy={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    const title = await screen.findByText('synthetic-notes');
    expect(title.closest('[data-hj-suppress]')).not.toBeNull();
    expect(
      document.querySelector(
        '[title*="synthetic"], [aria-label*="synthetic"], [alt*="synthetic"]'
      )
    ).toBeNull();
  });
});
