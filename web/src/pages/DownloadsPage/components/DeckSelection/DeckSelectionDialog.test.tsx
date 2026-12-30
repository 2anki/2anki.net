import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../../../../lib/i18n';
import { DeckSelectionDialog } from './DeckSelectionDialog';

const DECKS = [
  { key: 'a.apkg', name: 'Biology' },
  { key: 'b.apkg', name: 'History' },
];

let reply: { status: number; body: unknown };

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () =>
      new Response(JSON.stringify(reply.body), {
        status: reply.status,
        headers: { 'Content-Type': 'application/json' },
      })
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderDialog(onBuilt = vi.fn(), onClose = vi.fn()) {
  render(
    <DeckSelectionDialog decks={DECKS} onClose={onClose} onBuilt={onBuilt} />
  );
  return { onBuilt, onClose };
}

const downloadButton = () => screen.getByRole('button', { name: 'Download' });

describe('DeckSelectionDialog', () => {
  it('explains both choices with the deck count', () => {
    renderDialog();
    expect(screen.getByRole('radio', { name: /Separate decks/ })).toBeChecked();
    expect(
      screen.getByText(
        'A .zip of 2 .apkg files. Unzip it and import each file. Anki keeps them as 2 decks.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'A single .apkg. Import it once, and Anki shows each deck as a subdeck of 2anki.'
      )
    ).toBeInTheDocument();
  });

  it.each([
    [404, {}, 'Some of these decks are no longer in My decks.'],
    [409, {}, 'A download is already in progress.'],
    [503, {}, 'Downloads are busy right now.'],
    [500, {}, "Couldn't build the download. Try again."],
  ])('tells the user what a %d reply means', async (status, body, message) => {
    reply = { status, body };
    const { onBuilt } = renderDialog();
    fireEvent.click(downloadButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(onBuilt).not.toHaveBeenCalled();
    expect(downloadButton()).toBeEnabled();
  });

  it('explains why a combined deck could not be built and names the decks', async () => {
    reply = {
      status: 422,
      body: {
        code: 'nothing_to_download',
        missing: [{ key: 'b.apkg', name: 'History', reason: 'unreadable' }],
      },
    };
    renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: /One combined deck/ }));
    fireEvent.click(downloadButton());

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Nothing was downloaded.');
    expect(alert).toHaveTextContent(
      'Combining needs at least 2 decks that can be read.'
    );
    expect(alert).toHaveTextContent(
      "Couldn't combine History. Download it on its own."
    );
  });

  it('hands the built selection back with the chosen format', async () => {
    reply = {
      status: 200,
      body: { token: 't', included: DECKS, missing: [] },
    };
    const { onBuilt } = renderDialog();
    fireEvent.click(screen.getByRole('radio', { name: /One combined deck/ }));
    fireEvent.click(downloadButton());

    await vi.waitFor(() =>
      expect(onBuilt).toHaveBeenCalledWith({
        token: 't',
        format: 'merged',
        requested: 2,
        included: DECKS,
        missing: [],
      })
    );
  });

  it('closes on Cancel without building anything', () => {
    const { onClose } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  describe('in Arabic', () => {
    beforeEach(async () => {
      await act(() => i18n.changeLanguage('ar'));
    });

    afterEach(async () => {
      await act(() => i18n.changeLanguage('en'));
    });

    it('uses the Arabic dual for two decks', async () => {
      renderDialog();
      expect(
        await screen.findByRole('heading', { name: 'تنزيل رزمتين (2)' })
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          'ملف .zip يضم ملفَي .apkg (2). فك ضغطه واستورد كل ملف. يحتفظ بهما Anki على شكل رزمتين (2).'
        )
      ).toBeInTheDocument();
    });
  });
});
