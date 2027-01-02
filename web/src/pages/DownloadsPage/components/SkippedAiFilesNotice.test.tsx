import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it } from 'vitest';

import i18n from '../../../lib/i18n';
import { SkippedAiFilesNotice } from './SkippedAiFilesNotice';

describe('SkippedAiFilesNotice', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('names each file Claude made no cards from and why', () => {
    render(
      <SkippedAiFilesNotice
        files={[
          { name: 'week 3.pdf', reason: 'declined' },
          { name: 'scans.pdf', reason: 'no_text' },
        ]}
      />
    );

    expect(
      screen.getByText(
        'No cards came from 2 files. The other files are in this deck.'
      )
    ).toBeInTheDocument();
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual([
      'week 3.pdf: The AI declined it. Reword or remove the part it would not answer, then upload it again.',
      'scans.pdf: The AI found no text to make cards from. Check the file has text in it.',
    ]);
  });

  it('says the deck covers only part of a file the credits ran out on, apart from the files that made no cards', () => {
    render(
      <SkippedAiFilesNotice
        files={[
          { name: 'notes.pdf', reason: 'credits_ran_out' },
          { name: 'week 3.pdf', reason: 'declined' },
        ]}
      />
    );

    expect(
      screen.getByText(/You had too few AI credits left to finish/).textContent
    ).toBe(
      'You had too few AI credits left to finish, so this deck covers only part of this file: notes.pdf'
    );
    expect(
      screen.getByText(
        'No cards came from 1 file. The other files are in this deck.'
      )
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('says a file that waited past the ceiling took too long, not that credits ran out', () => {
    render(
      <SkippedAiFilesNotice
        files={[{ name: 'long.pdf', reason: 'took_too_long' }]}
      />
    );

    expect(screen.getByText(/Converting took too long/).textContent).toBe(
      'Converting took too long, so this deck covers only the first part of this file: long.pdf'
    );
    expect(screen.queryByText(/credits/)).toBeNull();
  });

  it('says a file whose conversion stopped partway covers only its first part', () => {
    render(
      <SkippedAiFilesNotice
        files={[{ name: 'long.pdf', reason: 'stopped_early' }]}
      />
    );

    expect(screen.getByText(/Converting stopped partway/).textContent).toBe(
      'Converting stopped partway, so this deck covers only the first part of this file: long.pdf'
    );
  });

  it('names a file the chosen AI provider refused among the files that made no cards', () => {
    render(
      <SkippedAiFilesNotice
        files={[{ name: 'kidney.html', reason: 'provider_unavailable' }]}
      />
    );

    expect(
      screen.getByText(
        'No cards came from 1 file. The other files are in this deck.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('listitem').textContent).toBe(
      "kidney.html: The AI provider you picked isn't available right now. Pick another one on your account page, then upload it again."
    );
    expect(screen.queryByText(/first part/)).toBeNull();
  });

  it('leaves out a file whose reason it does not know', () => {
    render(
      <SkippedAiFilesNotice
        files={[
          { name: 'a.md', reason: 'toString' },
          { name: 'b.md', reason: 'too_large' },
        ]}
      />
    );

    expect(
      screen.getByText(
        'No cards came from 1 file. The other files are in this deck.'
      )
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('lists five files and counts the rest', () => {
    render(
      <SkippedAiFilesNotice
        files={['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) => ({
          name: `${name}.md`,
          reason: 'no_text',
        }))}
      />
    );

    expect(
      screen.getByText(
        'No cards came from 7 files. The other files are in this deck.'
      )
    ).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText('And 2 more.')).toBeInTheDocument();
  });

  it('renders nothing when no reason is known', () => {
    const { container } = render(
      <SkippedAiFilesNotice files={[{ name: 'a.md', reason: 'exploded' }]} />
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('uses the Polish few plural form for three files', async () => {
    await i18n.changeLanguage('pl');
    render(
      <SkippedAiFilesNotice
        files={['a.md', 'b.md', 'c.md'].map((name) => ({
          name,
          reason: 'unreadable',
        }))}
      />
    );

    expect(
      screen.getByText(/Z 3 plików nie powstały żadne karty/)
    ).toBeInTheDocument();
  });
});
