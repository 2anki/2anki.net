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

  it('renders the hero headline in German', () => {
    renderHome();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Deine Notizen werden zu Anki-Karten',
      })
    ).toBeInTheDocument();
  });

  it('translates the hero line once, with no create-account link after it', () => {
    renderHome();
    const subtitle = i18n.t('common:home.hero.subtitle', { lng: 'de' });
    expect(subtitle).not.toBe(
      i18n.t('common:home.hero.subtitle', { lng: 'en' })
    );
    expect(screen.getAllByText(subtitle)).toHaveLength(1);
    expect(
      screen.getByRole('heading', { level: 1 }).nextElementSibling
    ).toHaveTextContent(subtitle);
    expect(
      screen.queryByRole('link', { name: 'Konto erstellen' })
    ).not.toBeInTheDocument();
  });

  it('translates the card options link in the FAQ', () => {
    renderHome();
    openQuestion('Kann es Lückentext- und Multiple-Choice-Karten machen?');
    expect(
      screen.getByRole('link', { name: 'Kartenoptionen' })
    ).toBeInTheDocument();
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
      'Was ist kostenlos?',
      'Weitere Möglichkeiten, Karten zu erstellen',
      'Bevor du anfängst',
      'Beliebte Konvertierungen',
      'Für dein Studium gemacht',
    ]);
  });

  it('translates the plural file line and reuses the page title', () => {
    renderHome();
    expect(
      screen.getByText('Obere Extremität: Nerven.apkg · 3 Karten')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Obere Extremität: Nerven' })
    ).toBeInTheDocument();
  });

  it('translates the example card sides and every Notion answer', () => {
    renderHome();
    const card = screen.getByRole('figure', { name: 'Die Karte in Anki' });
    expect(within(card).getByText('Vorderseite')).toBeInTheDocument();
    expect(within(card).getByText('Rückseite')).toBeInTheDocument();
    expect(within(card).getByText('N. axillaris')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Welcher Nerv ist bei einer Humerusschaftfraktur gefährdet?',
      })
    );
    expect(within(card).getByText('Nervus radialis')).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Was versorgt der N. musculocutaneus?',
      })
    );
    expect(
      within(card).getByText('Die Beugemuskeln des Oberarms')
    ).toBeInTheDocument();
  });

  it('translates the document examples and card navigation', () => {
    renderHome();

    expect(
      screen.getByRole('tablist', { name: 'Beispielnotizen' })
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'PDF' }));
    expect(
      screen.getByText('Herz-Kreislauf-Physiologie.pdf')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Herz-Kreislauf-Physiologie.apkg · 3 Karten')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Der Herzzyklus' })
    ).toBeInTheDocument();
    expect(screen.getByRole('figure')).toHaveTextContent('Diastole');

    fireEvent.click(screen.getByRole('button', { name: 'Nächste Karte' }));
    expect(screen.getByRole('figure')).toHaveTextContent('Systole');

    fireEvent.click(screen.getByRole('button', { name: 'Vorherige Karte' }));
    expect(screen.getByRole('figure')).toHaveTextContent('Diastole');

    fireEvent.click(screen.getByRole('tab', { name: 'Markdown' }));
    expect(
      screen.getByText('Erregungsleitung im Herzen.md')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Erregungsleitung im Herzen.apkg · 3 Karten')
    ).toBeInTheDocument();
    expect(screen.getByRole('figure')).toHaveTextContent('Der Sinusknoten.');
    expect(screen.getByText('Basic')).toBeInTheDocument();
  });
});
