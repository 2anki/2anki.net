import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';

import TemplatesPage from './TemplatesPage';

const TEMPLATE_NAME = 'Qzx synthetic note type';
const USER_TEXT = 'Qzx synthetic';

vi.mock('../../lib/backend/templates', () => ({
  getDefaultNoteTypes: vi.fn(async () => []),
  getOfficialNoteTypes: vi.fn(async () => []),
  getUserTemplates: vi.fn(async () => ({
    templates: [
      {
        id: 'mine',
        name: 'Qzx synthetic note type',
        description: 'Qzx synthetic description',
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

const attributesHoldingUserText = () =>
  document.querySelectorAll(
    ['aria-label', 'title', 'alt', 'placeholder', 'id', 'aria-describedby']
      .map((attribute) => `[${attribute}*="${USER_TEXT}"]`)
      .join(', ')
  );

describe('TemplatesPage keeps saved note type names out of Hotjar recordings', () => {
  it('puts no saved note type name in an attribute', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'Your note types' });

    expect(attributesHoldingUserText()).toHaveLength(0);
  });

  it('suppresses the saved note type name and description', async () => {
    renderPage();

    const name = await screen.findByRole('button', { name: TEMPLATE_NAME });
    expect(name.closest('[data-hj-suppress]')).not.toBeNull();
    expect(
      screen
        .getByText('Qzx synthetic description')
        .closest('[data-hj-suppress]')
    ).not.toBeNull();
  });

  it.each([
    ['button', 'Preview'],
    ['button', 'Download .apkg'],
    ['link', 'Edit'],
    ['button', 'Delete'],
  ])(
    'describes the %s "%s" with the note type name',
    async (role: string, name: string) => {
      renderPage();
      const section = await screen.findByRole('region', {
        name: 'Your note types',
      });

      expect(
        within(section).getByRole(role, { name, description: TEMPLATE_NAME })
      ).toBeInTheDocument();
    }
  );

  it('keeps the name out of the preview dialog attributes and suppresses its heading', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: TEMPLATE_NAME }));

    const dialog = await screen.findByRole('dialog', { name: TEMPLATE_NAME });
    expect(
      within(dialog)
        .getByRole('heading', { name: TEMPLATE_NAME })
        .closest('[data-hj-suppress]')
    ).not.toBeNull();
    expect(attributesHoldingUserText()).toHaveLength(0);
  });
});
