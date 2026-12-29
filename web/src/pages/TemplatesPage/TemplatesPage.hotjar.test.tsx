import { fireEvent, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';

import TemplatesPage from './TemplatesPage';
import { PREVIEW_READY_TYPE } from './components/PreviewFrame';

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
        previewData: { Word: 'Qzx preview front', Meaning: 'Qzx preview back' },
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

const PREVIEW_TEXT = 'Qzx preview';

const elementsWithPreviewInAnAttribute = () =>
  [...document.querySelectorAll('*')]
    .filter((element) =>
      [...element.attributes].some((attribute) =>
        attribute.value.includes(PREVIEW_TEXT)
      )
    )
    .map((element) => element.outerHTML.slice(0, 120));

const deliveredDocument = (frame: HTMLIFrameElement) => {
  const target = frame.contentWindow;
  if (target == null) throw new Error('frame has no window');
  const postMessage = vi.spyOn(target, 'postMessage');
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { type: PREVIEW_READY_TYPE },
      source: target,
    })
  );
  const [message, origin] = postMessage.mock.calls.at(-1) ?? [];
  return { message, origin };
};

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

  it('keeps the preview document out of every attribute on the page and in the dialog', async () => {
    renderPage();
    await screen.findByRole('region', { name: 'Your note types' });
    expect(elementsWithPreviewInAnAttribute()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: TEMPLATE_NAME }));
    await screen.findByRole('dialog', { name: TEMPLATE_NAME });
    expect(elementsWithPreviewInAnAttribute()).toEqual([]);
  });

  it('suppresses the whole saved note type row and the dialog card', async () => {
    renderPage();
    const name = await screen.findByRole('button', { name: TEMPLATE_NAME });
    const row = name.closest('li');
    expect(row?.closest('[data-hj-suppress]')).not.toBeNull();
    expect(
      row?.querySelector('iframe')?.closest('[data-hj-suppress]')
    ).not.toBeNull();

    fireEvent.click(name);
    const dialog = await screen.findByRole('dialog', { name: TEMPLATE_NAME });
    expect(
      within(dialog).getByTitle('Front').closest('[data-hj-suppress]')
    ).not.toBeNull();
    expect(
      within(dialog).getByTitle('Back').closest('[data-hj-suppress]')
    ).not.toBeNull();
  });

  it('hands the preview document to the row and dialog frames once they say ready', async () => {
    renderPage();
    const name = await screen.findByRole('button', { name: TEMPLATE_NAME });
    const rowFrame = name.closest('li')?.querySelector('iframe');
    if (rowFrame == null) throw new Error('row has no preview frame');
    expect(deliveredDocument(rowFrame)).toEqual({
      message: expect.objectContaining({
        html: expect.stringContaining('Qzx preview front'),
      }),
      origin: '*',
    });

    fireEvent.click(name);
    const dialog = await screen.findByRole('dialog', { name: TEMPLATE_NAME });
    expect(
      deliveredDocument(within(dialog).getByTitle('Back') as HTMLIFrameElement)
        .message
    ).toEqual(
      expect.objectContaining({
        html: expect.stringContaining('Qzx preview back'),
      })
    );
  });
});
