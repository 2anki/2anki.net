import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import ImportPage from './ImportPage';
import ApkgDropZone from './components/ApkgDropZone';
import ImportProgress from './components/ImportProgress';
import NotionPagePicker from './components/NotionPagePicker';

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    searchTopLevelPages: vi.fn(async () => [
      {
        id: 'page-1',
        object: 'page',
        title: 'synthetic-notes',
        url: 'https://www.notion.so/page-1',
      },
    ]),
  }),
}));

vi.mock('../SearchPage/helpers/useNotionData', () => ({
  default: () => ({ loading: false, connected: true }),
}));

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: () => ({ data: { locals: {} } }),
}));

const importedPage = vi.hoisted(() => ({
  url: `https://www.notion.so/Qzx-synthetic-import-${'a'.repeat(32)}`,
}));

vi.mock('./hooks/useImportJob', () => ({
  default: () => ({
    phase: 'completed',
    progress: { total_notes: 3, imported: 3 },
    notionPageUrl: importedPage.url,
    truncated: false,
    submit: vi.fn(),
    reset: vi.fn(),
  }),
}));

describe('Anki to Notion import Hotjar suppression', () => {
  it('suppresses the picked deck filename in the drop zone', () => {
    render(
      <ApkgDropZone
        file={new File(['x'], 'synthetic-notes.apkg')}
        onFileSelected={vi.fn()}
        onFileRejected={vi.fn()}
        disabled={false}
      />
    );

    expect(
      screen.getByText('synthetic-notes.apkg').closest('[data-hj-suppress]')
    ).not.toBeNull();
  });

  it('suppresses the filename and page title in the progress summary', () => {
    render(
      <ImportProgress
        imported={1}
        total={3}
        fileName="synthetic-notes.apkg"
        pageTitle="Synthetic page"
        statusText={null}
      />
    );

    expect(
      screen.getByText(/synthetic-notes\.apkg/).closest('[data-hj-suppress]')
    ).not.toBeNull();
  });

  it('suppresses Notion page titles in the page picker', async () => {
    render(
      <NotionPagePicker
        selectedPageId={null}
        onPageSelected={vi.fn()}
        disabled={false}
      />
    );

    expect(
      (await screen.findByText('synthetic-notes')).closest('[data-hj-suppress]')
    ).not.toBeNull();
  });

  it('suppresses the completion notice that names the target page', () => {
    render(
      <MemoryRouter>
        <ImportPage setError={vi.fn()} />
      </MemoryRouter>
    );

    expect(
      screen.getByText(/3 notes added to your/).closest('[data-hj-suppress]')
    ).not.toBeNull();
  });

  it('links to the imported Notion page without its title slug', () => {
    render(
      <MemoryRouter>
        <ImportPage setError={vi.fn()} />
      </MemoryRouter>
    );

    expect(
      screen.getByRole('link', { name: 'Open in Notion' })
    ).toHaveAttribute('href', `https://www.notion.so/${'a'.repeat(32)}`);
    expect(document.querySelector('[href*="Qzx"]')).toBeNull();
  });

  it('masks the link when the page URL carries no page id', () => {
    importedPage.url = 'https://www.notion.com/Qzx-synthetic-import';
    try {
      render(
        <MemoryRouter>
          <ImportPage setError={vi.fn()} />
        </MemoryRouter>
      );

      const link = screen.getByRole('link', { name: 'Open in Notion' });
      expect(link).toHaveAttribute(
        'href',
        'https://www.notion.com/Qzx-synthetic-import'
      );
      expect(link.closest('[data-hj-suppress]')).not.toBeNull();
    } finally {
      importedPage.url = `https://www.notion.so/Qzx-synthetic-import-${'a'.repeat(32)}`;
    }
  });
});
