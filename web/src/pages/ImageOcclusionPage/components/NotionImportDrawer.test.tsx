import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotionImportDrawer } from './NotionImportDrawer';

vi.mock('../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    searchTopLevelPages: vi.fn(async () => [
      { id: 'page-1', object: 'page', title: 'synthetic-page', url: '' },
    ]),
  }),
}));

describe('NotionImportDrawer Hotjar suppression', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              results: [
                {
                  id: 'image-1',
                  type: 'image',
                  image: {
                    type: 'external',
                    external: { url: 'https://example.com/a.png' },
                    caption: [{ plain_text: 'synthetic-caption' }],
                  },
                },
                {
                  id: 'image-2',
                  type: 'image',
                  image: {
                    type: 'external',
                    external: { url: 'https://example.com/b.png' },
                    caption: [{ plain_text: 'synthetic-caption-two' }],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
      )
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('suppresses Notion page titles and images and keeps captions out of alt text', async () => {
    render(
      <NotionImportDrawer
        isOpen={true}
        onClose={vi.fn()}
        onImport={vi.fn()}
        isPaying={true}
        currentCount={0}
      />
    );

    const title = await screen.findByText('synthetic-page');
    expect(title.closest('[data-hj-suppress]')).not.toBeNull();
    const image = screen.getByRole('img', { name: 'Notion image 1' });
    expect(image.closest('[data-hj-suppress]')).not.toBeNull();
    expect(
      document.querySelector(
        '[title*="synthetic"], [aria-label*="synthetic"], [alt*="synthetic"]'
      )
    ).toBeNull();
  });

  it('numbers each image so the toggles read apart without their captions', async () => {
    render(
      <NotionImportDrawer
        isOpen={true}
        onClose={vi.fn()}
        onImport={vi.fn()}
        isPaying={true}
        currentCount={0}
      />
    );

    await screen.findByText('synthetic-page');
    expect(
      screen.getAllByRole('img').map((image) => image.getAttribute('alt'))
    ).toEqual(['Notion image 1', 'Notion image 2']);
  });
});
