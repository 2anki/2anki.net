import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import NotionPagePicker from './NotionPagePicker';
import TrackerParentPicker from './TrackerParentPicker';
import { NotionImportDrawer } from '../../ImageOcclusionPage/components/NotionImportDrawer';
import ImportPagePicker from '../../ImportPage/components/NotionPagePicker';
import { Backend } from '../../../lib/backend/Backend';

const RAW_OUTAGE_MESSAGE = 'Notion is having trouble right now.';

describe('Notion page pickers when Notion is down', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/favorite') {
          return new Response('[]', { status: 200 });
        }
        return new Response(
          JSON.stringify({
            code: 'notion_unavailable',
            message: RAW_OUTAGE_MESSAGE,
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        );
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('shows the Ankify page picker its own copy, not the server text', async () => {
    render(
      <MemoryRouter>
        <NotionPagePicker
          backend={new Backend()}
          onSelect={vi.fn()}
          busyId={null}
          selectLabel="Make this a deck"
          busyLabel="Subscribing…"
          subscribedLabel="Subscribed"
        />
      </MemoryRouter>
    );

    expect(
      await screen.findByText(/couldn't load your notion pages/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(RAW_OUTAGE_MESSAGE)).toBeNull();
  });

  it('shows the tracker picker its own copy, not the server text', async () => {
    render(
      <TrackerParentPicker
        backend={new Backend()}
        busy={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(
      await screen.findByText(/couldn't load your notion pages/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(RAW_OUTAGE_MESSAGE)).toBeNull();
  });

  it('shows the image occlusion drawer its own copy, not the server text', async () => {
    render(
      <NotionImportDrawer
        isOpen
        onClose={vi.fn()}
        onImport={vi.fn()}
        isPaying={false}
        currentCount={0}
      />
    );

    expect(
      await screen.findByText(/couldn't reach notion/i)
    ).toBeInTheDocument();
    expect(screen.queryByText(RAW_OUTAGE_MESSAGE)).toBeNull();
  });

  it('shows a localized error and keeps Search available in the import page picker', async () => {
    render(
      <ImportPagePicker
        selectedPageId={null}
        onPageSelected={vi.fn()}
        disabled={false}
      />
    );

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('notion/top-level-pages'),
        expect.anything()
      )
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /search/i })).toBeEnabled()
    );
    expect(screen.queryByText(RAW_OUTAGE_MESSAGE)).toBeNull();
    expect(screen.queryByText(/no pages found/i)).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent(
      /couldn't load your notion pages/i
    );
    expect(
      screen.getAllByRole('button').map((button) => button.textContent)
    ).toEqual(['Search']);
  });
});
