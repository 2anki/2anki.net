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
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Deine Notizen rein. Ein Anki-Stapel raus.',
      })
    ).toBeInTheDocument();
  });

  it('translates the hero line, with no create-account link after it', () => {
    renderHome();
    expect(
      screen.getByText(
        'Zieh einen Notion-Export, ein PDF, eine Word-Datei, Folien oder eine Tabelle hierher. Toggles, Überschriften und Frage-Antwort-Paare werden zu Karten, und du lädst eine .apkg herunter, die sich in Anki öffnet.'
      )
    ).toBeInTheDocument();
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
      'Was du hochladen kannst',
      'Wie aus einer Seite ein Stapel wird',
      'Was kostenlos ist und was Bezahlen dazugibt',
      'Auf dem Handy oder in deinem KI-Chat',
      'Was Leute zuerst fragen',
      'Mach einen Stapel aus deiner nächsten Vorlesung',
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
});
