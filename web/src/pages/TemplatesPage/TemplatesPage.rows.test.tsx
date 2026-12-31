import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../lib/i18n';
import TemplatesPage from './TemplatesPage';

vi.mock('../../lib/backend/templates', () => ({
  getDefaultNoteTypes: vi.fn(async () => []),
  getOfficialNoteTypes: vi.fn(async () => []),
  getUserTemplates: vi.fn(async () => ({
    templates: [
      {
        id: 'mine',
        name: 'My vocabulary',
        description: 'Saved by me',
        baseType: 'basic',
        noteType: {
          id: 1,
          name: 'Basic',
          type: 0,
          tmpls: [
            { name: 'Card 1', ord: 0, qfmt: '{{Word}}', afmt: '{{Meaning}}' },
          ],
          flds: [
            { name: 'Word', ord: 0 },
            { name: 'Meaning', ord: 1 },
          ],
          css: '',
        },
        previewData: { Word: 'hus', Meaning: 'house' },
        tags: [],
      },
    ],
    hiddenIds: [],
  })),
  deleteUserTemplate: vi.fn(),
  downloadNoteTypeApkg: vi.fn(),
}));

function renderPage() {
  return render(
    <HelmetProvider>
      <MemoryRouter>
        <TemplatesPage />
      </MemoryRouter>
    </HelmetProvider>
  );
}

describe('TemplatesPage rows for saved note types', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('lists a saved note type with edit and delete and shows its fields on preview', async () => {
    renderPage();

    const section = await screen.findByRole('region', {
      name: 'Your note types',
    });
    const row = within(section).getByRole('listitem');
    expect(within(row).queryByText('Word · Meaning')).not.toBeInTheDocument();
    expect(
      within(row).getByRole('link', {
        name: 'Edit',
        description: 'My vocabulary',
      })
    ).toHaveAttribute('href', '/templates/edit/mine');
    expect(
      within(row).getByRole('button', {
        name: 'Delete',
        description: 'My vocabulary',
      })
    ).toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: 'Preview' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('Word · Meaning')).toBeInTheDocument();
    expect(dialog.getByRole('link', { name: 'Edit' })).toHaveAttribute(
      'href',
      '/templates/edit/mine'
    );
  });

  it('labels the row actions in German', async () => {
    await i18n.changeLanguage('de');
    renderPage();

    const row = await screen.findByRole('listitem');
    expect(
      screen.getByRole('searchbox', { name: 'Vorlagen suchen' })
    ).toBeInTheDocument();
    const flip = within(row).getByRole('button', { name: 'Antwort zeigen' });
    fireEvent.click(flip);
    expect(flip).toHaveAccessibleName('Vorderseite zeigen');
    expect(
      within(row).getByRole('button', {
        name: 'Vorschau',
        description: 'My vocabulary',
      })
    ).toHaveTextContent('Vorschau');
    expect(within(row).getByText('Herunterladen')).toBeInTheDocument();
  });

  it('finds saved cards by the translated category name', async () => {
    await i18n.changeLanguage('de');
    renderPage();
    const query = await screen.findByRole('searchbox');
    fireEvent.change(query, { target: { value: 'Lückentext' } });
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
    fireEvent.change(query, { target: { value: 'Einfach' } });
    expect(screen.getByRole('listitem')).toHaveTextContent('My vocabulary');
  });
});
