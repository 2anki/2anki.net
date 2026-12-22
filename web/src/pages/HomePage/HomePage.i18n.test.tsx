import { act, render, screen } from '@testing-library/react';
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
        name: 'Anki-Karten aus deinen Notizen erstellen',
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
      'Wie aus einer Seite ein Stapel wird',
      'Was du hochladen kannst',
      'Was kostenlos ist und was Bezahlen dazugibt',
      'Auf dem Handy oder in deinem KI-Chat',
      'Was Leute zuerst fragen',
      'Beliebte Konvertierungen',
      'Für dein Studium gemacht',
    ]);
  });

  it('translates the plural file line in the drawn example', () => {
    renderHome();
    expect(
      screen.getByText('Nerven obere Extremität.apkg · 3 Karten')
    ).toBeInTheDocument();
  });

  it('translates the example table and its answers', () => {
    renderHome();
    expect(
      screen.getByRole('columnheader', { name: 'Vorderseite' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('columnheader', { name: 'Rückseite' })
    ).toBeInTheDocument();
    expect(screen.getByText('Nervus radialis')).toBeInTheDocument();
    expect(
      screen.getByText('Die Beugemuskeln des Oberarms')
    ).toBeInTheDocument();
  });
});
