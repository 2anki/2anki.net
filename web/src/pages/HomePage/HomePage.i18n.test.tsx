import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../../lib/i18n';
import { HomePage } from './HomePage';

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

function openQuestion(question: string) {
  const details = screen.getByText(question).closest('details');
  if (details == null) throw new Error('question not rendered');
  act(() => {
    details.open = true;
  });
}

function renderHome() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <HomePage setErrorMessage={vi.fn()} isLoggedIn={false} />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('HomePage in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('renders one German headline with Anki-Karten accented', () => {
    renderHome();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    const heading = screen.getByRole('heading', {
      level: 1,
      name: 'Mach aus deinen Notizen Anki-Karten',
    });

    expect(heading).toBeInTheDocument();
    expect(
      within(heading).getByText('Anki-Karten', { selector: 'span' })
    ).toBeInTheDocument();
    expect(heading.querySelectorAll('span')).toHaveLength(1);
  });

  it('omits the old subtitle and create-account link', () => {
    renderHome();
    const subtitle = i18n.t('common:home.hero.subtitle', { lng: 'de' });

    expect(screen.queryByText(subtitle)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Konto erstellen' })
    ).not.toBeInTheDocument();
  });

  it('translates the card options link in the FAQ', () => {
    renderHome();
    openQuestion('Kann es Lückentext- und Multiple-Choice-Karten machen?');
    expect(
      screen.getByRole('link', { name: 'Kartenoptionen' })
    ).toHaveAttribute('href', '/card-options');
  });

  it('translates every section heading', () => {
    renderHome();
    expect(
      screen
        .getAllByRole('heading', { level: 2 })
        .map((heading) => heading.textContent)
    ).toEqual([
      'Wie aus deinen Notizen Karten werden',
      'Was du hochladen kannst',
      'Wie viele Karten sind kostenlos?',
      'Weitere Möglichkeiten, einen Stapel zu erstellen',
      'Bevor du anfängst',
      'Beliebte Konvertierungen',
      'Für dein Studium gemacht',
    ]);
  });

  it('translates the separate counts and reuses the verified page title', () => {
    renderHome();

    expect(screen.getByText('Obere Extremität: Nerven.apkg')).toBeVisible();
    expect(screen.getByText('3 Karten')).toBeVisible();
    expect(screen.getByText('3 Toggles')).toBeVisible();
    expect(
      screen.getByRole('heading', { name: 'Obere Extremität: Nerven' })
    ).toBeVisible();
    expect(
      screen.getByRole('group', { name: 'Notion-Seite' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('group', { name: 'Anki-Stapel' })
    ).toBeInTheDocument();
  });

  it('translates the card sides, answer controls and every Notion answer', () => {
    renderHome();
    const card = screen.getByRole('figure', { name: 'Die Karte in Anki' });
    const answers = [
      {
        front: 'Welcher Nerv versorgt den M. deltoideus?',
        back: 'N. axillaris',
      },
      {
        front: 'Welcher Nerv ist bei einer Humerusschaftfraktur gefährdet?',
        back: 'Nervus radialis',
      },
      {
        front: 'Was versorgt der N. musculocutaneus?',
        back: 'Die Beugemuskeln des Oberarms',
      },
    ];

    for (const { front, back } of answers) {
      fireEvent.click(screen.getByRole('button', { name: front }));
      expect(within(card).getByText('Vorderseite')).toBeInTheDocument();
      expect(within(card).getByText(front)).toBeVisible();

      const show = within(card).getByRole('button', {
        name: 'Antwort anzeigen',
      });
      expect(show).not.toHaveAttribute('aria-expanded');
      expect(within(card).getByText(back)).not.toBeVisible();

      fireEvent.click(show);
      expect(within(card).getByText('Rückseite')).toBeInTheDocument();
      expect(within(card).getByText(back)).toBeVisible();
      expect(
        within(card).getByRole('button', { name: 'Antwort ausblenden' })
      ).toBeVisible();
    }
  });

  it('translates the Notion hint and card navigation', () => {
    renderHome();

    expect(
      screen.getByText('Wähle ein Toggle aus, um die Karte zu sehen.')
    ).toBeVisible();
    expect(within(screen.getByRole('figure')).getByText('Basic')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Nächste Karte' }));
    expect(screen.getByRole('figure')).toHaveTextContent(
      'Welcher Nerv ist bei einer Humerusschaftfraktur gefährdet?'
    );
    expect(screen.getByText('Karte 2 von 3')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Vorherige Karte' }));
    expect(screen.getByRole('figure')).toHaveTextContent(
      'Welcher Nerv versorgt den M. deltoideus?'
    );
    expect(screen.getByText('Karte 1 von 3')).toBeInTheDocument();
  });

  it('renders translated plan allowances and the connector link', () => {
    renderHome();
    const plans = screen.getByRole('region', {
      name: 'Wie viele Karten sind kostenlos?',
    });

    expect(plans).toHaveTextContent(
      'Ohne Konto kannst du bis zu 21 Karten pro Umwandlung erstellen.'
    );
    expect(plans).toHaveTextContent(
      'Mit einem kostenlosen Konto bekommst du 100 Karten im Monat.'
    );
    expect(
      screen.getByRole('link', { name: 'Connector einrichten' })
    ).toHaveAttribute('href', '/documentation/start-here/use-in-claude/');
  });
});
