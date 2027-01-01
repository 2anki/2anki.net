import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ImportPage from './ImportPage';

const api = vi.hoisted(() => ({
  getNotionConnectionInfo: vi.fn(async () => ({ isConnected: true })),
  searchTopLevelPages: vi.fn(async () => [
    { id: 'notes', title: 'Study notes' },
  ]),
  startImportToNotion: vi.fn(async () => ({ job_id: 'test-job' })),
}));
vi.mock('../../lib/backend/get2ankiApi', () => ({ get2ankiApi: () => api }));
vi.mock('../../lib/backend/getUserLocals', () => ({
  getUserLocals: async () => ({ locals: {} }),
}));

function renderImport() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <ImportPage setError={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function openImport() {
  renderImport();
  return screen.findByRole('button', { name: 'Drop your .apkg file here' });
}

function drop(target: HTMLElement, name: string) {
  const file = new File(['test'], name);
  fireEvent.drop(target, { dataTransfer: { files: [file] } });
  return file;
}

describe('Anki to Notion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('links a disconnected account to Notion before asking for a deck', async () => {
    api.getNotionConnectionInfo.mockResolvedValueOnce({ isConnected: false });
    renderImport();
    expect(
      await screen.findByRole('link', { name: 'Connect to Notion' })
    ).toHaveAttribute('href', '/notion');
    expect(
      screen.queryByRole('button', { name: 'Drop your .apkg file here' })
    ).toBeNull();
    expect(api.searchTopLevelPages).not.toHaveBeenCalled();
  });

  it('retries a connection lookup instead of prompting for a new connection', async () => {
    api.getNotionConnectionInfo.mockRejectedValueOnce(new Error('offline'));
    renderImport();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /couldn't check your Notion connection/i
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('button', { name: 'Drop your .apkg file here' })
    ).toBeInTheDocument();
  });

  it('waits for a deck and clears it when a replacement is rejected', async () => {
    const target = await openImport();
    expect(api.searchTopLevelPages).not.toHaveBeenCalled();
    drop(target, 'notes.apkg');
    await screen.findByRole('button', { name: 'Study notes' });
    drop(target, 'notes.pdf');
    expect(screen.getByRole('alert')).toHaveTextContent(
      "This file isn't an Anki deck"
    );
    expect(screen.queryByText('notes.apkg')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Quick import' })
    ).not.toBeInTheDocument();
  });

  it('clears the selected destination when a new search starts', async () => {
    drop(await openImport(), 'notes.apkg');
    const page = await screen.findByRole('button', { name: 'Study notes' });
    fireEvent.click(page);
    expect(page).toHaveAttribute('aria-pressed', 'true');
    const submit = screen.getByRole('button', {
      name: 'Import to selected page',
    });
    expect(submit).toBeEnabled();
    api.searchTopLevelPages.mockResolvedValueOnce([]);
    fireEvent.change(screen.getByRole('searchbox'), {
      target: { value: 'Other' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('No pages found');
    expect(submit).toBeDisabled();
  });

  it('shows the default destination for quick import after a page selection', async () => {
    const file = drop(await openImport(), 'notes.apkg');
    fireEvent.click(await screen.findByRole('button', { name: 'Study notes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quick import' }));
    expect(api.startImportToNotion).toHaveBeenCalledWith(file, undefined);
    expect(await screen.findByText(/2anki Imports/)).toHaveTextContent(
      'notes.apkg'
    );
    expect(screen.queryByText('0 of 0 notes')).not.toBeInTheDocument();
  });

  it('recovers from a failed page search without losing the deck', async () => {
    api.searchTopLevelPages.mockRejectedValueOnce(new Error('offline'));
    const file = drop(await openImport(), 'notes.apkg');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /couldn't load your notion pages/i
    );
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Study notes' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Import to selected page' })
    );
    expect(api.startImportToNotion).toHaveBeenCalledWith(file, 'notes');
    expect(await screen.findByText(/Study notes/)).toHaveTextContent(
      'notes.apkg'
    );
  });

  it('keeps the deck on Try again without automatically resubmitting it', async () => {
    api.startImportToNotion.mockRejectedValueOnce(new Error('offline'));
    drop(await openImport(), 'notes.apkg');
    fireEvent.click(screen.getByRole('button', { name: 'Quick import' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(screen.getByText('notes.apkg')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Study notes' })
    ).toHaveAttribute('aria-pressed', 'false');
    expect(api.startImportToNotion).toHaveBeenCalledTimes(1);
  });
});
