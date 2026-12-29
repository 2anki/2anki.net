import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import NotionPagePicker from './NotionPagePicker';
import { Backend } from '../../../lib/backend/Backend';
import NotionObject from '../../../lib/interfaces/NotionObject';

const samplePage = (overrides: Partial<NotionObject> = {}): NotionObject => ({
  id: 'page-1',
  object: 'page',
  title: 'Slash commands',
  url: 'https://www.notion.so/Slash-commands-abc123',
  icon: '📘',
  ...overrides,
});

const makeBackend = (pages: NotionObject[]): Backend =>
  ({
    searchTopLevelPages: vi.fn(async () => pages),
  }) as unknown as Backend;

const renderPicker = (
  backend: Backend,
  onSelect: (id: string, page?: NotionObject) => void = vi.fn()
) =>
  render(
    <MemoryRouter>
      <NotionPagePicker
        backend={backend}
        onSelect={onSelect}
        busyId={null}
        selectLabel="Make this a deck"
        busyLabel="Subscribing…"
        subscribedLabel="Subscribed"
      />
    </MemoryRouter>
  );

describe('NotionPagePicker — link to source Notion page', () => {
  test('renders an anchor to the page URL with target="_blank" and rel="noreferrer"', async () => {
    const backend = makeBackend([samplePage()]);
    renderPicker(backend);

    const link = await screen.findByRole('link', {
      name: /^open in notion \(new tab\)$/i,
    });
    expect(link).toHaveAttribute(
      'href',
      'https://www.notion.so/Slash-commands-abc123'
    );
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
  });

  test('links to the page without its title slug', async () => {
    const backend = makeBackend([
      samplePage({
        title: 'Qzx synthetic page',
        url: `https://www.notion.so/Qzx-synthetic-page-${'d'.repeat(32)}`,
      }),
    ]);
    renderPicker(backend);

    const link = await screen.findByRole('link', {
      name: /^open in notion \(new tab\)$/i,
    });
    expect(link).toHaveAttribute(
      'href',
      `https://www.notion.so/${'d'.repeat(32)}`
    );
    expect(document.querySelector('[href*="Qzx"]')).toBeNull();
  });

  test('renders a "Set rules" link to /rules/<page id> using the same id as make-deck', async () => {
    const backend = makeBackend([samplePage({ id: 'page-xyz' })]);
    renderPicker(backend);

    const setRules = await screen.findByRole('link', {
      name: /^set rules$/i,
    });
    expect(setRules).toHaveAttribute('href', '/rules/page-xyz');
  });

  test('aria-label and title say the link opens in a new tab', async () => {
    const backend = makeBackend([samplePage({ title: 'My study notes' })]);
    renderPicker(backend);

    const link = await screen.findByRole('link', {
      name: 'Open in Notion (new tab)',
    });
    expect(link).toHaveAttribute('title', 'Open in Notion (new tab)');
  });

  test('clicking the Notion link does not call onSelect', async () => {
    const onSelect = vi.fn();
    const backend = makeBackend([samplePage()]);
    renderPicker(backend, onSelect);

    const link = await screen.findByRole('link', {
      name: /^open in notion \(new tab\)$/i,
    });
    fireEvent.click(link);

    expect(onSelect).not.toHaveBeenCalled();
  });

  test('renders no anchor when page.url is missing', async () => {
    const backend = makeBackend([samplePage({ url: '' })]);
    renderPicker(backend);

    await waitFor(() =>
      expect(screen.getByText('Slash commands')).toBeInTheDocument()
    );
    expect(
      screen.queryByRole('link', { name: /^open in notion \(new tab\)$/i })
    ).not.toBeInTheDocument();
  });
});

describe('NotionPagePicker Hotjar suppression', () => {
  test('suppresses Notion page titles from Hotjar recordings', async () => {
    renderPicker(makeBackend([samplePage({ title: 'synthetic-notes' })]));

    const title = await screen.findByText('synthetic-notes');
    expect(title.closest('[data-hj-suppress]')).not.toBeNull();
  });

  test('keeps Notion page titles out of labels and tooltips', async () => {
    renderPicker(makeBackend([samplePage({ title: 'synthetic-notes' })]));

    expect(
      await screen.findByRole('link', {
        name: 'Open in Notion (new tab)',
        description: 'synthetic-notes',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'Set rules',
        description: 'synthetic-notes',
      })
    ).toBeInTheDocument();
    expect(
      document.querySelector(
        '[title*="synthetic"], [aria-label*="synthetic"], [alt*="synthetic"]'
      )
    ).toBeNull();
  });
});
