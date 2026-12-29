import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import PrintPreview, { PrintPreviewState } from './PrintPreview';

const baseProps = {
  state: 'ready' as PrintPreviewState,
  imageSrc: 'data:image/png;base64,AAA',
  totalCards: 42,
  previewedCards: 3,
  paying: false,
  freePrintAvailable: true as boolean | null,
  optionsChanged: false,
  downloadBusy: false,
  passBusy: false,
  errorMessage: null as string | null,
  onUpdatePreview: vi.fn(),
  onDownload: vi.fn(),
  onPass: vi.fn(),
  onPreviewAnother: vi.fn(),
};

const renderPreview = (overrides: Partial<typeof baseProps> = {}) =>
  render(
    <MemoryRouter>
      <PrintPreview {...baseProps} {...overrides} />
    </MemoryRouter>
  );

describe('PrintPreview', () => {
  it('captions a sliced preview with the previewed and total counts', () => {
    renderPreview({ totalCards: 42, previewedCards: 3 });
    expect(screen.getByText(/first 3 of 42 cards/i)).toBeInTheDocument();
  });

  it('captions a whole-deck preview as all cards', () => {
    renderPreview({ totalCards: 2, previewedCards: 2 });
    expect(screen.getByText(/all 2 cards/i)).toBeInTheDocument();
    expect(screen.queryByText(/of 2 cards/i)).not.toBeInTheDocument();
  });

  it('captions a one-card deck in the singular', () => {
    renderPreview({ totalCards: 1, previewedCards: 1 });
    expect(
      screen.getByText(/your 1 card, exactly as it'll print/i)
    ).toBeInTheDocument();
  });

  it('shows the download action and free-PDF hint for a free user with the print available', () => {
    const onDownload = vi.fn();
    renderPreview({ onDownload });
    const button = screen.getByRole('button', {
      name: /Download the full PDF/i,
    });
    fireEvent.click(button);
    expect(onDownload).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText(/Uses your 1 free PDF this month/i)
    ).toBeInTheDocument();
  });

  it('shows the day pass and See all plans once the free print is used', () => {
    const onPass = vi.fn();
    renderPreview({ freePrintAvailable: false, onPass });
    fireEvent.click(screen.getByRole('button', { name: /Get a day pass/i }));
    expect(onPass).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('link', { name: /See all plans/i })
    ).toHaveAttribute('href', '/pricing/');
    expect(screen.queryByText(/Uses your 1 free PDF/i)).not.toBeInTheDocument();
  });

  it('hides the free-PDF hint for a paying user', () => {
    renderPreview({ paying: true });
    expect(
      screen.getByRole('button', { name: /Download the full PDF/i })
    ).toBeInTheDocument();
    expect(screen.queryByText(/Uses your 1 free PDF/i)).not.toBeInTheDocument();
  });

  it('tells a free user with a free PDF left that it covers the download, not that they pay', () => {
    renderPreview({ paying: false, freePrintAvailable: true });
    expect(
      screen.getByText(
        'Previewing is free, and your free PDF this month covers the whole deck.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/only pay/i)).not.toBeInTheDocument();
  });

  it('matches the free-PDF lede to the download action while the free print state is unknown', () => {
    renderPreview({ paying: false, freePrintAvailable: null });
    expect(
      screen.getByText(
        'Previewing is free, and your free PDF this month covers the whole deck.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/only pay/i)).not.toBeInTheDocument();
  });

  it.each([true, null])(
    'does not promise the whole deck to a free user over the free PDF card cap (free print %s)',
    (freePrintAvailable) => {
      renderPreview({ paying: false, freePrintAvailable, totalCards: 1500 });
      expect(
        screen.getByText(
          'Previewing is free. Free PDFs cover up to 1000 cards, so get a day pass or a plan to print the whole deck.'
        )
      ).toBeInTheDocument();
      expect(
        screen.queryByText(/covers the whole deck/i)
      ).not.toBeInTheDocument();
    }
  );

  it('keeps the whole-deck lede for a free deck exactly at the free PDF card cap', () => {
    renderPreview({
      paying: false,
      freePrintAvailable: true,
      totalCards: 1000,
    });
    expect(
      screen.getByText(
        'Previewing is free, and your free PDF this month covers the whole deck.'
      )
    ).toBeInTheDocument();
  });

  it('keeps the used lede for a free user over the cap whose free PDF is used', () => {
    renderPreview({
      paying: false,
      freePrintAvailable: false,
      totalCards: 1500,
    });
    expect(
      screen.getByText(
        'Previewing is free. Your free PDF for this month is used. Get a day pass or a plan to print the whole deck.'
      )
    ).toBeInTheDocument();
  });

  it('shows a paying user over the cap no payment lede', () => {
    renderPreview({ paying: true, freePrintAvailable: true, totalCards: 1500 });
    expect(screen.queryByText(/Previewing is free/i)).not.toBeInTheDocument();
  });

  it('tells a free user whose free PDF is used what prints the whole deck', () => {
    renderPreview({ paying: false, freePrintAvailable: false });
    expect(
      screen.getByText(
        'Previewing is free. Your free PDF for this month is used. Get a day pass or a plan to print the whole deck.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/only pay/i)).not.toBeInTheDocument();
  });

  it.each([true, false, null])(
    'shows a paying user no payment lede (free print %s)',
    (freePrintAvailable) => {
      renderPreview({ paying: true, freePrintAvailable });
      expect(screen.queryByText(/Previewing is free/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/only pay/i)).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /Download the full PDF/i })
      ).toBeInTheDocument();
    }
  );

  it('offers Update preview only when options changed', () => {
    const onUpdatePreview = vi.fn();
    const { rerender } = renderPreview({ optionsChanged: false });
    expect(
      screen.queryByRole('button', { name: /Update preview/i })
    ).not.toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <PrintPreview
          {...baseProps}
          optionsChanged
          onUpdatePreview={onUpdatePreview}
        />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole('button', { name: /Update preview/i }));
    expect(onUpdatePreview).toHaveBeenCalledTimes(1);
  });

  it('toggles zoom on the preview image', () => {
    renderPreview();
    const zoom = screen.getByRole('button', { name: /first 3 of 42 cards/i });
    expect(zoom).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(zoom);
    expect(zoom).toHaveAttribute('aria-pressed', 'true');
  });

  it('renders the empty state with no payment ask', () => {
    renderPreview({ state: 'empty' });
    expect(screen.getByText(/no cards to print/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Download the full PDF/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Get a day pass/i })
    ).not.toBeInTheDocument();
  });

  it('renders the error state with the message and no payment ask', () => {
    renderPreview({ state: 'error', errorMessage: 'Something went wrong' });
    expect(screen.getByText('Something went wrong')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Download the full PDF/i })
    ).not.toBeInTheDocument();
  });

  it('shows a rendering spinner while the preview is being made', () => {
    renderPreview({ state: 'rendering' });
    expect(screen.getByText(/Making your preview/i)).toBeInTheDocument();
  });
});

describe('PrintPreview Hotjar suppression', () => {
  it('suppresses the rendered card sheet', () => {
    const { container } = renderPreview();
    expect(
      container.querySelector('img')?.closest('[data-hj-suppress]')
    ).not.toBeNull();
  });
});
