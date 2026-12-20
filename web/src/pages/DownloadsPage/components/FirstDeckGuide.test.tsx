import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../../lib/i18n';
import { FirstDeckGuide, NOTION_EXPORT_HELP_HREF } from './FirstDeckGuide';

function renderGuide() {
  return render(
    <MemoryRouter>
      <FirstDeckGuide />
    </MemoryRouter>
  );
}

function stepItems(): HTMLElement[] {
  return within(screen.getByRole('list')).getAllByRole('listitem');
}

describe('FirstDeckGuide', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('is a region named by its heading', () => {
    renderGuide();
    const name = 'Make your first deck';
    const heading = screen.getByRole('heading', { level: 2, name });
    const region = screen.getByRole('region', { name });
    expect(region).toContainElement(heading);
  });

  it('lists the three steps to a first deck in order', () => {
    renderGuide();
    const items = stepItems();
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('Add your notes');
    expect(items[1]).toHaveTextContent('Download the deck');
    expect(items[2]).toHaveTextContent('Import it into Anki');
  });

  it('keeps list semantics explicit for Safari, which drops them with list-style none', () => {
    renderGuide();
    const list = screen.getByRole('list');
    expect(list.tagName).toBe('OL');
    expect(list).toHaveAttribute('role', 'list');
    for (const item of stepItems()) {
      expect(item.tagName).toBe('LI');
      expect(item).toHaveAttribute('role', 'listitem');
    }
  });

  it('hides step numbers from screen readers, which read list order', () => {
    renderGuide();
    const number = within(stepItems()[0]).getByText('1');
    expect(number).toHaveAttribute('aria-hidden', 'true');
  });

  it('leads with uploading a file, which needs no Notion connection', () => {
    renderGuide();
    const first = screen.getAllByRole('link')[0];
    expect(first).toHaveAccessibleName('Upload a file');
    expect(first).toHaveAttribute('href', '/upload/');
  });

  it('keeps the upload and Notion choices inside step 1', () => {
    renderGuide();
    const [first, second, third] = stepItems();
    const upload = screen.getByRole('link', { name: 'Upload a file' });
    const notion = screen.getByRole('link', { name: 'Pick a Notion page' });
    expect(first).toContainElement(upload);
    expect(first).toContainElement(notion);
    expect(second).not.toContainElement(upload);
    expect(third).not.toContainElement(notion);
  });

  it('tabs from upload to Notion to the export help in reading order', () => {
    renderGuide();
    const links = screen.getAllByRole('link');
    const names = links.map((link) => link.textContent);
    expect(names).toEqual([
      'Upload a file',
      'Pick a Notion page',
      'How to export pages from Notion',
    ]);
  });

  it('offers a Notion page as the second way in', () => {
    renderGuide();
    const notion = screen.getByRole('link', { name: 'Pick a Notion page' });
    expect(notion).toHaveAttribute('href', '/notion');
  });

  it('links to the Notion export guide', () => {
    renderGuide();
    const name = 'How to export pages from Notion';
    const help = screen.getByRole('link', { name });
    expect(help).toHaveAttribute('href', NOTION_EXPORT_HELP_HREF);
  });

  it('puts every action in the keyboard focus order', () => {
    renderGuide();
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(3);
    for (const link of links) {
      link.focus();
      expect(link).toHaveFocus();
    }
  });

  it('claims no deck, download or import that has not happened', () => {
    renderGuide();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/imported|downloaded/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/your deck is ready/i)).not.toBeInTheDocument();
  });

  it('renders in German', async () => {
    await i18n.changeLanguage('de');
    renderGuide();
    const name = 'Erstelle deinen ersten Stapel';
    expect(await screen.findByRole('heading', { name })).toBeInTheDocument();
    const upload = screen.getByRole('link', { name: 'Datei hochladen' });
    expect(upload).toHaveAttribute('href', '/upload/');
  });
});
