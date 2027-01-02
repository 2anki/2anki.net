import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import i18n from '../../../../lib/i18n';
import { ConversionResult } from './ConversionResult';

vi.mock('../../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

function renderResult(node: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>
  );
}

describe('ConversionResult in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('translates the success card count and helper', () => {
    renderResult(<ConversionResult variant="success" count={5} />);
    expect(screen.getByText('Karten')).toBeInTheDocument();
    expect(screen.getByText(/Bereit für Anki/i)).toBeInTheDocument();
    expect(screen.getByText(/Reihenfolge des Dokuments/i)).toBeInTheDocument();
  });

  it('translates the expired-Notion failure message', () => {
    renderResult(
      <ConversionResult
        variant="failed"
        title={null}
        failureReason="notion_token_expired"
        source="notion"
        onMapColumns={vi.fn()}
      />
    );
    expect(
      screen.getByText(/Notion-Verbindung abgelaufen/i)
    ).toBeInTheDocument();
    expect(screen.getByText('Notion neu verbinden')).toBeInTheDocument();
  });

  it.each([
    'This upload is too large to process — it decompresses to over 4.0 GB. Split it into smaller uploads and try again.',
    'This upload is too large to process — it holds over 200,000 files. Split it into smaller uploads and try again.',
    'This upload is too large to process — it holds over 0.5 GB of text in memory. Split it into smaller uploads and try again.',
  ])('translates the unpacked-too-large failure %s', (reason) => {
    const { container } = renderResult(
      <ConversionResult
        variant="failed"
        title={null}
        failureReason={reason}
        source="upload"
        onMapColumns={vi.fn()}
      />
    );
    expect(
      screen.getByText(
        'Dieser Upload ist zu groß für die Verarbeitung. Teile ihn in kleinere Uploads auf und versuche es erneut.'
      )
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain('too large to process');
  });

  it('translates the page-limit failure the server stores in English', () => {
    renderResult(
      <ConversionResult
        variant="failed"
        title={null}
        failureReason="This file has more than 100 pages, over the limit without a plan. Split it into parts of 100 pages or fewer and convert each one, or choose a plan to convert it in one go."
        source="upload"
        onMapColumns={vi.fn()}
      />
    );
    expect(screen.getByText(/mehr als 100 Seiten/)).toBeInTheDocument();
    expect(screen.queryByText(/over the limit without a plan/)).toBeNull();
  });

  it('translates the time-limit failure the server stores in English', () => {
    renderResult(
      <ConversionResult
        variant="failed"
        title={null}
        failureReason="This conversion took longer than the time budget. Try splitting the file into smaller pieces, or remove very large embedded images."
        source="upload"
        onMapColumns={vi.fn()}
      />
    );
    expect(
      screen.getByText(/länger gedauert als das Zeitlimit/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/time budget/)).toBeNull();
  });

  it('translates a file refused as not a PowerPoint', () => {
    renderResult(
      <ConversionResult
        variant="failed"
        title={null}
        failureReason="This file isn't a PowerPoint presentation. Export it as .pptx from PowerPoint, Keynote, or Google Slides, then upload it again."
        source="upload"
        onMapColumns={vi.fn()}
      />
    );
    expect(
      screen.getByText(
        'Diese Datei ist keine PowerPoint-Präsentation. Exportiere sie in PowerPoint, Keynote oder Google Slides als .pptx und lade sie dann erneut hoch.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/isn't a PowerPoint/)).toBeNull();
  });

  it('translates an upload not converted because the AI provider changed', () => {
    renderResult(
      <ConversionResult
        variant="failed"
        title={null}
        failureReason="You changed AI provider, so this file wasn't converted. Upload it again."
        source="upload"
        onMapColumns={vi.fn()}
      />
    );
    expect(
      screen.getByText(
        'Du hast den KI-Anbieter gewechselt, deshalb wurde diese Datei nicht umgewandelt. Lade sie noch einmal hoch.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/You changed AI provider/)).toBeNull();
  });

  it('translates an upload refused because the picked AI provider is not available', () => {
    renderResult(
      <ConversionResult
        variant="failed"
        title={null}
        failureReason="The AI provider you picked isn't available right now. Nothing was sent and no credits were used. Pick another one on your account page."
        source="upload"
        onMapColumns={vi.fn()}
      />
    );
    expect(
      screen.getByText(
        'Der KI-Anbieter, den du gewählt hast, ist gerade nicht verfügbar. Es wurde kein Guthaben verbraucht. Wähle auf deiner Kontoseite einen anderen.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/isn't available right now/)).toBeNull();
  });

  it.each([
    ['the current wording', 'then upload the file again.'],
    ['the wording stored before', 'then upload it again.'],
  ])('translates a file refused as nested too deeply in %s', (_l, ending) => {
    renderResult(
      <ConversionResult
        variant="failed"
        title={null}
        failureReason={`This file has too many blocks nested inside each other to convert. Move the most deeply nested blocks to the top level, ${ending}`}
        source="upload"
        onMapColumns={vi.fn()}
      />
    );
    expect(
      screen.getByText(
        'Diese Datei enthält zu viele ineinander verschachtelte Blöcke und kann nicht konvertiert werden. Verschiebe die am tiefsten verschachtelten Blöcke auf die oberste Ebene und lade die Datei dann erneut hoch.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/nested inside each other/)).toBeNull();
  });

  it('translates the paywall headline for an exhausted free limit', () => {
    renderResult(
      <ConversionResult
        variant="paywalled"
        title={null}
        limit={100}
        cardsUsed={100}
      />
    );
    expect(
      screen.getByText(
        'Du hast deine 100 kostenlosen Karten diesen Monat erreicht'
      )
    ).toBeInTheDocument();
  });
});
