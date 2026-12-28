import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import WordLayoutField from './WordLayoutField';
import sharedStyles from '../../styles/shared.module.css';

function preferencesServer(stored: Record<string, string> | null) {
  const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
    Promise.resolve(
      init?.method === 'PATCH'
        ? new Response(null, { status: 204 })
        : new Response(
            JSON.stringify({
              cardOptions: stored,
              theme: null,
              language: null,
              ankiWebAcknowledgedAt: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
    )
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('WordLayoutField', () => {
  beforeEach(() => {
    document.documentElement.dataset.auth = '1';
    localStorage.clear();
  });

  afterEach(() => {
    delete document.documentElement.dataset.auth;
    vi.unstubAllGlobals();
  });

  it('shows the choice saved on the account', async () => {
    preferencesServer({ 'word-layout': 'labels' });
    render(<WordLayoutField />);
    const select = screen.getByLabelText('How your Word documents are written');
    await waitFor(() => expect(select).toHaveValue('labels'));
    expect(
      screen.getByText(/2anki uses this only when it can't tell/)
    ).toBeInTheDocument();
  });

  it('styles the picker as a shared select so its chevron clears the text', () => {
    preferencesServer(null);
    render(<WordLayoutField />);
    expect(
      screen.getByLabelText('How your Word documents are written')
    ).toHaveClass(sharedStyles.select);
  });

  it('starts on Detect automatically with nothing saved', async () => {
    preferencesServer(null);
    render(<WordLayoutField />);
    const select = screen.getByLabelText('How your Word documents are written');
    await waitFor(() => expect(select).toBeEnabled());
    expect(select).toHaveValue('auto');
    expect(
      screen.getAllByRole('option').map((option) => option.textContent)
    ).toEqual([
      'Detect automatically',
      'Each question, then its answer below it',
      'Labels such as Question: and Answer:',
      'Question and answer in one paragraph, on separate lines',
      'Term and definition on one line',
    ]);
  });

  it.each(['line-break', 'term-definition'])(
    'saves %s to the account and not to this browser',
    async (layout) => {
      const fetchMock = preferencesServer(null);
      render(<WordLayoutField />);
      const select = screen.getByLabelText(
        'How your Word documents are written'
      );
      await waitFor(() => expect(select).toBeEnabled());
      fireEvent.change(select, { target: { value: layout } });
      await waitFor(() =>
        expect(
          fetchMock.mock.calls
            .filter(([, init]) => init?.method === 'PATCH')
            .map(([, init]) => JSON.parse(String(init?.body)))
        ).toEqual([{ cardOptions: { 'word-layout': layout } }])
      );
      expect(localStorage.getItem('word-layout')).toBeNull();
    }
  );

  it('shows a saved term and definition layout', async () => {
    preferencesServer({ 'word-layout': 'term-definition' });
    render(<WordLayoutField />);
    const select = screen.getByLabelText('How your Word documents are written');
    await waitFor(() => expect(select).toHaveValue('term-definition'));
  });
});
