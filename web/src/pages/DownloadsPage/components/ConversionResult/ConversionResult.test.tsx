import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18n from '../../../../lib/i18n';
import { ConversionResult } from './ConversionResult';
import { parseMonthlyLimitPayload } from './parseMonthlyLimitPayload';
import type { RescueStatus } from '../../helpers/rescueStatus';
import { mockDevice } from '../../../../test/mockDevice';

const mockTrack = vi.fn();
vi.mock('../../../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => mockTrack(...args),
}));
vi.mock('../../../../lib/analytics/fireAnalyticsEvent', () => ({
  fireAnalyticsEvent: vi.fn(),
}));

const mockStartPassCheckout = vi.fn();
vi.mock('../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ startPassCheckout: mockStartPassCheckout }),
}));

const mockStartUnlimitedUpgrade = vi.fn();
vi.mock('../../../../lib/backend/startUnlimitedUpgrade', () => ({
  startUnlimitedUpgrade: (...args: unknown[]) =>
    mockStartUnlimitedUpgrade(...args),
}));

vi.mock('../../hooks/useJobs', () => ({ default: vi.fn() }));

describe('parseMonthlyLimitPayload', () => {
  it('parses valid JSON with code monthly_limit', () => {
    const json = JSON.stringify({
      code: 'monthly_limit',
      cards_used: 80,
      limit: 100,
      reset_on: '2026-07-01T00:00:00.000Z',
    });
    expect(parseMonthlyLimitPayload(json)).toMatchObject({
      code: 'monthly_limit',
      cards_used: 80,
      limit: 100,
    });
  });

  it('returns null for plain text (old job format)', () => {
    expect(parseMonthlyLimitPayload('Monthly card limit reached')).toBeNull();
  });

  it('returns null for JSON with wrong code', () => {
    expect(
      parseMonthlyLimitPayload(JSON.stringify({ code: 'other' }))
    ).toBeNull();
  });

  it('returns null for null input', () => {
    expect(parseMonthlyLimitPayload(null)).toBeNull();
  });
});

describe('ConversionResult — paywalled variant', () => {
  beforeEach(() => {
    mockTrack.mockClear();
    mockStartPassCheckout.mockReset();
  });

  const renderPaywall = (
    props: Partial<{
      cardsUsed: number;
      limit: number;
      resetOn?: string;
      deckCap?: number;
    }> = {}
  ) => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ConversionResult
            variant="paywalled"
            title="Big deck"
            limit={props.limit ?? 100}
            cardsUsed={props.cardsUsed ?? 56}
            resetOn={
              'resetOn' in props ? props.resetOn : '2026-07-01T00:00:00.000Z'
            }
            deckCap={props.deckCap}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
  };

  it('shows the used-of-limit headline when cards_used is below the limit', () => {
    renderPaywall({ cardsUsed: 56, limit: 100 });
    expect(
      screen.getByText("You've used 56 of your 100 free cards this month")
    ).toBeInTheDocument();
  });

  it('names the per-deck cap of a throwaway-email account, not the month', () => {
    renderPaywall({ cardsUsed: 30, limit: 100, deckCap: 21 });

    expect(
      screen.getByText(
        'That is more cards than a throwaway email address can convert at once.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'On a throwaway email address, you can convert up to 21 cards at once. Change your email address to convert more.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/free cards this month/)).toBeNull();
  });

  it('shows the reached headline when cards_used is at or above the limit', () => {
    renderPaywall({ cardsUsed: 121, limit: 100 });
    expect(
      screen.getByText("You've reached your 100 free cards this month")
    ).toBeInTheDocument();
    expect(screen.queryByText(/121 of/)).toBeNull();
  });

  it('states the reset date in absolute long form when reset_on is present', () => {
    renderPaywall({ resetOn: '2026-07-01T00:00:00.000Z' });
    expect(
      screen.getByText(/Your free cards refresh on 1 July 2026/)
    ).toBeInTheDocument();
  });

  it('drops the refresh clause when reset_on is absent', () => {
    renderPaywall({ resetOn: undefined });
    expect(
      screen.getByText(/Get a pass to keep converting now/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/refresh on/)).toBeNull();
    expect(screen.queryByText(/undefined/)).toBeNull();
  });

  it('fires paywall_shown once with the downloads-limit surface on mount', () => {
    renderPaywall();
    expect(mockTrack).toHaveBeenCalledWith('paywall_shown', {
      surface: 'downloads-limit',
    });
  });

  it('leads with the Day Pass as the primary CTA, then Week Pass, then Pro', () => {
    renderPaywall();
    expect(
      screen.getByRole('button', { name: 'Get Day Pass · $6' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Get Week Pass · $12' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Upgrade to Pro' })
    ).toBeInTheDocument();
  });

  it('fires paywall_pass_clicked with plan=day and starts the 24h checkout', async () => {
    mockStartPassCheckout.mockResolvedValue({ status: 'error' });
    renderPaywall();
    fireEvent.click(screen.getByRole('button', { name: 'Get Day Pass · $6' }));
    await waitFor(() => {
      expect(mockTrack).toHaveBeenCalledWith('paywall_pass_clicked', {
        surface: 'downloads-limit',
        plan: 'day',
      });
      expect(mockStartPassCheckout).toHaveBeenCalledWith(
        '24h',
        undefined,
        'downloads-limit'
      );
    });
  });

  it('says to confirm the email when the pass is refused over an unproven plan', async () => {
    mockStartPassCheckout.mockResolvedValue({
      status: 'conflict',
      code: 'confirm_address',
      expiresAt: null,
    });
    renderPaywall();

    fireEvent.click(screen.getByRole('button', { name: 'Get Day Pass · $6' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A plan is already billed to this email. Confirm this email with a sign-in link, then try again.'
    );
  });

  it('fires paywall_pass_clicked with plan=week and starts the 7d checkout', async () => {
    mockStartPassCheckout.mockResolvedValue({ status: 'error' });
    renderPaywall();
    fireEvent.click(
      screen.getByRole('button', { name: 'Get Week Pass · $12' })
    );
    await waitFor(() => {
      expect(mockTrack).toHaveBeenCalledWith('paywall_pass_clicked', {
        surface: 'downloads-limit',
        plan: 'week',
      });
      expect(mockStartPassCheckout).toHaveBeenCalledWith(
        '7d',
        undefined,
        'downloads-limit'
      );
    });
  });

  it('fires paywall_upgrade_clicked with plan=unlimited on the Pro link', () => {
    mockStartUnlimitedUpgrade.mockClear();
    renderPaywall();
    const proLink = screen.getByRole('link', { name: 'Upgrade to Pro' });
    expect(proLink).toHaveAttribute('href', '/pricing/?source=downloads-limit');
    fireEvent.click(proLink);
    expect(mockTrack).toHaveBeenCalledWith('paywall_upgrade_clicked', {
      surface: 'downloads-limit',
      plan: 'unlimited',
    });
    expect(mockStartUnlimitedUpgrade).toHaveBeenCalledWith('downloads-limit');
  });
});

describe('ConversionResult — success variant', () => {
  it('renders the card count and the clean-cards confirmation for a finished deck', () => {
    render(
      <MemoryRouter>
        <ConversionResult variant="success" count={34} />
      </MemoryRouter>
    );

    expect(screen.getByText('34')).toBeInTheDocument();
    expect(screen.getByText('cards')).toBeInTheDocument();
    expect(
      screen.getByText('No empty backs, no stray characters. Ready for Anki.')
    ).toBeInTheDocument();
  });

  it('tells the learner the cards keep the document order in Anki', () => {
    render(
      <MemoryRouter>
        <ConversionResult variant="success" count={76} />
      </MemoryRouter>
    );

    expect(
      screen.getByText("Cards keep the document's order in Anki.")
    ).toBeInTheDocument();
  });

  it('uses the singular noun for a one-card deck', () => {
    render(
      <MemoryRouter>
        <ConversionResult variant="success" count={1} />
      </MemoryRouter>
    );

    expect(screen.getByText('1')).toBeInTheDocument();
    expect(screen.getByText('card')).toBeInTheDocument();
  });
});

describe('ConversionResult — failed variant', () => {
  it('renders the error message from classifyUploadError', () => {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Bad deck"
          failureReason="too_large: file exceeds limit"
          source="upload"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(screen.queryByRole('link', { name: 'Upgrade to Pro' })).toBeNull();
  });

  it.each(['claude_parse_failed', 'claude_response_truncated'])(
    'renders the designer copy for %s instead of the raw identifier',
    (reason) => {
      render(
        <MemoryRouter>
          <ConversionResult
            variant="failed"
            title="Study notes"
            failureReason={reason}
            source="upload"
            onMapColumns={vi.fn()}
          />
        </MemoryRouter>
      );

      expect(screen.queryByText(new RegExp(reason))).toBeNull();
      expect(
        screen.getByText(/Something went wrong while making your cards/)
      ).toBeInTheDocument();
    }
  );

  const EMPTY_DECK_REASON =
    'No cards in this deck yet. 2anki makes a card from every Notion toggle.';

  it('teaches toggles when the empty deck came from Notion', () => {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Study notes"
          failureReason={EMPTY_DECK_REASON}
          source="notion"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(screen.getByText(/Notion toggle/)).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'See how toggles become cards' })
    ).toBeInTheDocument();
  });

  it.each(['upload', 'dropbox', 'drive'] as const)(
    'explains the file, not toggles, when the empty deck came from %s',
    (source) => {
      render(
        <MemoryRouter>
          <ConversionResult
            variant="failed"
            title="Study notes"
            failureReason={EMPTY_DECK_REASON}
            source={source}
            onMapColumns={vi.fn()}
          />
        </MemoryRouter>
      );

      expect(screen.queryByText(/toggle/i)).toBeNull();
      expect(
        screen.getByText(/No cards came out of this file/)
      ).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'See supported formats' })
      ).toHaveAttribute('href', '/documentation/reference/file-formats/');
    }
  );

  it('renders notion token expired reconnect link when source is notion and reason is notion_token_expired', () => {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Notion page"
          failureReason="notion_token_expired"
          source="notion"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(
      screen.getByRole('link', { name: 'Reconnect Notion' })
    ).toBeInTheDocument();
  });

  it('shows the toggle teaching copy and docs CTA for an empty deck without falling through to Check status', () => {
    const emptyDeckReason =
      "No cards in this deck yet. 2anki makes a card from every Notion toggle — the toggle title becomes the question, what's inside becomes the answer. Wrap your key terms in toggles, then convert again.";
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Empty Notion page"
          failureReason={emptyDeckReason}
          source="notion"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(
      screen.getByText(/makes a card from every Notion toggle/i)
    ).toBeInTheDocument();
    const cta = screen.getByRole('link', {
      name: 'See how toggles become cards',
    });
    expect(cta.getAttribute('href')).toBe(
      '/documentation/cards/notion-blocks/'
    );
    expect(screen.queryByText(/Check status/i)).toBeNull();
  });

  it('names the filter setting when a card filter emptied the deck', () => {
    const allFilteredReason =
      'No cards in this deck yet. Your card filter removed every card. Cherry pick keeps only toggles marked 🍒 and skip drops toggles marked 🥑. Turn the filter off in card settings, or mark the toggles you want, then convert again.';
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Filtered Notion page"
          failureReason={allFilteredReason}
          source="notion"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(
      screen.getByText(/Cherry pick keeps only toggles marked/i)
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/makes a card from every Notion toggle/i)
    ).toBeNull();
    expect(
      screen.getByRole('link', { name: 'See how toggles become cards' })
    ).toHaveAttribute('href', '/documentation/cards/notion-blocks/');
  });

  it('tells the user the page had no readable text for a no_content empty deck', () => {
    const noContentReason =
      'No cards in this deck yet. This file had no text we could read. Check that you exported the page with its content, then convert again.';
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Blank upload"
          failureReason={noContentReason}
          source="upload"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(screen.getByText(/no text we could read/i)).toBeInTheDocument();
    expect(screen.queryByText(/No cards came out of this file/)).toBeNull();
  });

  const NOTION_EMPTY_PAGE_REASON =
    "No cards in this deck yet. This Notion page looks empty, or 2anki can't see what's on it. Add 2anki to this page and its sub-pages in Notion's Connections menu, then convert again.";

  it('tells an empty Notion page to check it is shared, not to add toggles', () => {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Blank Notion page"
          failureReason={NOTION_EMPTY_PAGE_REASON}
          source="notion"
          onMapColumns={vi.fn()}
          rescue={[{ rule: 'paragraphs', cards: 3 }]}
          onRescue={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(
      screen.getByText(/This Notion page looks empty/)
    ).toBeInTheDocument();
    expect(screen.getByText(/Connections menu/)).toBeInTheDocument();
    expect(screen.queryByText(/every Notion toggle/)).toBeNull();
    expect(
      screen.getByRole('link', { name: 'How to share a page with 2anki' })
    ).toHaveAttribute('href', '/documentation/start-here/connect-notion/');
    expect(screen.queryByRole('button', { name: /paragraphs/ })).toBeNull();
  });

  const EMPTY_ANSWERS_REASON =
    'No cards in this deck yet. Your toggles have no answer inside them. Add an answer inside each toggle in Notion, then convert again.';

  it('tells a Notion page whose toggles are all empty to fill them in, not to add toggles', () => {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Study notes"
          failureReason={EMPTY_ANSWERS_REASON}
          source="notion"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(
      screen.getByText(/Your toggles have no answer inside them/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Wrap your key terms in toggles/)).toBeNull();
  });

  const ANSWERS_NOT_LOADED_REASON =
    "No cards in this deck yet. 2anki couldn't load the answers inside your toggles from Notion. Convert again in a minute.";
  const TRUNCATED_REASON =
    'No cards in this deck yet. The free plan reads the first 100 blocks of a page, and they held no cards. Move your toggles to the top of the page, or upgrade to convert the whole page.';
  const NOT_SHARED_REASON =
    "No cards in this deck yet. Part of this page lives on pages 2anki can't see, like the source of a synced block. Add 2anki to those pages in Notion's Connections menu, then convert again.";

  function renderNotionFailure(failureReason: string) {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Study notes"
          failureReason={failureReason}
          source="notion"
          onMapColumns={vi.fn()}
          rescue={[{ rule: 'paragraphs', cards: 3 }]}
          onRescue={vi.fn()}
        />
      </MemoryRouter>
    );
  }

  it('tells a Notion page whose answers did not load to convert again, not that its toggles are empty', () => {
    renderNotionFailure(ANSWERS_NOT_LOADED_REASON);

    expect(
      screen.getByText(/couldn't load the answers inside your toggles/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/no answer inside them/)).toBeNull();
    expect(screen.queryByText(/Wrap your key terms in toggles/)).toBeNull();
    expect(screen.queryByRole('button', { name: /paragraphs/ })).toBeNull();
  });

  it('tells a free page cut off at 100 blocks where it stopped and links to pricing', () => {
    renderNotionFailure(TRUNCATED_REASON);

    expect(screen.getByText(/reads the first 100 blocks/)).toBeInTheDocument();
    expect(screen.queryByText(/Wrap your key terms in toggles/)).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Upgrade to Pro' })
    ).toHaveAttribute('href', '/pricing/?source=truncated-conversion');
    expect(
      screen.getByRole('button', { name: /paragraphs/ })
    ).toBeInTheDocument();
  });

  it('tells a page with unshared parts to add 2anki to them', () => {
    renderNotionFailure(NOT_SHARED_REASON);

    expect(
      screen.getByText(/lives on pages 2anki can't see/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/Wrap your key terms in toggles/)).toBeNull();
    expect(
      screen.getByRole('link', { name: 'How to share a page with 2anki' })
    ).toHaveAttribute('href', '/documentation/start-here/connect-notion/');
  });

  it('keeps the upload copy for an upload whose reason carries a Notion marker', () => {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="notes.md"
          failureReason={ANSWERS_NOT_LOADED_REASON}
          source="upload"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(
      screen.queryByText(/couldn't load the answers inside your toggles/)
    ).toBeNull();
    expect(
      screen.getByText(/No cards came out of this file/)
    ).toBeInTheDocument();
  });

  const paragraphsOffer = {
    rule: 'paragraphs' as const,
    cards: 4,
    sample: [
      {
        front: 'Osmosis',
        back: 'Osmosis is water moving across a membrane.',
      },
    ],
  };

  it('offers the paragraphs deck with its sample cards on an empty Notion page of prose', () => {
    const onRescue = vi.fn();
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Study notes"
          failureReason={EMPTY_DECK_REASON}
          source="notion"
          onMapColumns={vi.fn()}
          rescue={[paragraphsOffer]}
          onRescue={onRescue}
        />
      </MemoryRouter>
    );

    expect(
      screen.getByText('You can still make cards from this page:')
    ).toBeInTheDocument();
    expect(screen.getByText('Osmosis')).toBeInTheDocument();
    expect(
      screen.getByText('Osmosis is water moving across a membrane.')
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Make 4 cards from the paragraphs' })
    );
    expect(onRescue).toHaveBeenCalledWith(paragraphsOffer);
    expect(
      screen.getByRole('link', { name: 'See how toggles become cards' })
    ).toBeInTheDocument();
  });

  it('lets the rescue sample front and back follow their own script', () => {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Study notes"
          failureReason={EMPTY_DECK_REASON}
          source="notion"
          onMapColumns={vi.fn()}
          rescue={[paragraphsOffer]}
          onRescue={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(screen.getByText('Osmosis', { selector: 'span' })).toHaveAttribute(
      'dir',
      'auto'
    );
    expect(
      screen.getByText('Osmosis is water moving across a membrane.', {
        selector: 'span',
      })
    ).toHaveAttribute('dir', 'auto');
  });

  function renderOffer(rescueStatus: RescueStatus | null, onRescue = vi.fn()) {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Study notes"
          failureReason={EMPTY_DECK_REASON}
          source="notion"
          onMapColumns={vi.fn()}
          rescue={[paragraphsOffer]}
          onRescue={onRescue}
          rescueStatus={rescueStatus}
        />
      </MemoryRouter>
    );
    return onRescue;
  }

  it('says the deck is building and ignores a second tap while it runs', () => {
    const onRescue = renderOffer({ kind: 'building' });

    const button = screen.getByRole('button', {
      name: 'Make 4 cards from the paragraphs',
    });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(onRescue).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Building your deck.');
  });

  it('points a free user over the monthly limit at the upgrade', () => {
    renderOffer({ kind: 'limit', limit: 100 });

    expect(screen.getByRole('status')).toHaveTextContent(
      "You've reached your 100 free cards this month."
    );
    expect(
      screen.getByRole('link', { name: 'Upgrade to Pro' })
    ).toHaveAttribute('href', '/pricing/?source=downloads-limit');
  });

  it('says how many cards were made and when the limit resets when the refusal carried them', () => {
    renderOffer({
      kind: 'limit',
      limit: 100,
      monthlyLimit: {
        cardsUsed: 100,
        limit: 100,
        resetOn: '2026-12-01T00:00:00.000Z',
      },
    });

    expect(screen.getByRole('status')).toHaveTextContent(
      "You've used your 100 free cards this month. You've made 100 of 100. The limit resets on 1 December 2026. Upgrade to Pro"
    );
    expect(
      screen.getByRole('link', { name: 'Upgrade to Pro' })
    ).toHaveAttribute('href', '/pricing/?source=downloads-limit');
  });

  it.each([
    [{ kind: 'oneAtATime' } as const, 'Free plan converts one page at a time.'],
    [{ kind: 'alreadyRunning' } as const, 'This page is already converting.'],
    [{ kind: 'failed' } as const, "Couldn't start this deck. Try again."],
  ])('explains a re-run that did not start (%o)', (status, text) => {
    renderOffer(status);

    expect(screen.getByRole('status')).toHaveTextContent(text);
    expect(
      screen.getByRole('button', { name: 'Make 4 cards from the paragraphs' })
    ).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('does not offer a rescue when a card filter emptied the deck', () => {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Filtered Notion page"
          failureReason="No cards in this deck yet. Your card filter removed every card."
          source="notion"
          onMapColumns={vi.fn()}
          rescue={[paragraphsOffer]}
          onRescue={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(screen.queryByRole('button', { name: /paragraphs/ })).toBeNull();
  });

  it.each([
    ['upload', 'MemoryError', /smaller files/i],
    ['upload', 'Killed', /smaller files/i],
    ['notion', 'MemoryError', /subpage/i],
    ['notion', 'Killed', /subpage/i],
  ] as const)(
    'keeps the too-large copy for a %s job whose reason carries %s',
    (source, marker, copy) => {
      render(
        <MemoryRouter>
          <ConversionResult
            variant="failed"
            title="Big export"
            failureReason={`Traceback (most recent call last):\n${marker}`}
            source={source}
            onMapColumns={vi.fn()}
          />
        </MemoryRouter>
      );

      expect(screen.getByText(copy)).toBeInTheDocument();
    }
  );

  it('shows a subpages recovery hint when the server reports a too-large OOM failure', () => {
    const tooLargeReason =
      'This page is too large for us to convert in one go. Split it into smaller pages — or convert it section by section — and try again.';
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Big Notion export"
          failureReason={tooLargeReason}
          source="notion"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(screen.getByText(/subpage/i)).toBeInTheDocument();
  });

  it('tells a file upload that ran out of room to split into smaller files', () => {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Big lecture PDF"
          failureReason="This page is too large for us to convert in one go."
          source="upload"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(
      screen.getByText(
        'This file is too large to convert in one go. Split it into smaller files and convert each one separately.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/subpage/i)).toBeNull();
  });

  it.each([
    ['upload', 'This page is too large for us to convert in one go.'],
    ['notion', 'This page is too large for us to convert in one go.'],
    [
      'upload',
      'This upload is too large to process. Split it into smaller uploads and try again.',
    ],
  ] as const)(
    'points an iPhone visitor at the app when a %s job failed with: %s',
    (source, failureReason) => {
      const restoreDevice = mockDevice('iphone');
      mockTrack.mockClear();
      try {
        render(
          <MemoryRouter>
            <ConversionResult
              variant="failed"
              title="Big lecture PDF"
              failureReason={failureReason}
              source={source}
              onMapColumns={vi.fn()}
            />
          </MemoryRouter>
        );
        const link = screen.getByRole('link', {
          name: 'On iPhone or iPad? The 2anki app converts Markdown, PDF, and Notion exports on your device, with nothing to upload',
        });
        expect(link).toHaveAttribute('href', '/app/');
        fireEvent.click(link);
        expect(mockTrack).toHaveBeenCalledWith('home_native_app_link_clicked', {
          placement: 'downloads_too_large',
        });
      } finally {
        restoreDevice();
      }
    }
  );

  it('shows no app line for a too-large job on a Mac', () => {
    const restoreDevice = mockDevice('mac');
    try {
      render(
        <MemoryRouter>
          <ConversionResult
            variant="failed"
            title="Big lecture PDF"
            failureReason="This page is too large for us to convert in one go."
            source="upload"
            onMapColumns={vi.fn()}
          />
        </MemoryRouter>
      );
      expect(screen.queryByText(/On iPhone or iPad\?/)).toBeNull();
    } finally {
      restoreDevice();
    }
  });

  it('shows no app line on an iPhone for a failure that is not about size', () => {
    const restoreDevice = mockDevice('iphone');
    try {
      render(
        <MemoryRouter>
          <ConversionResult
            variant="failed"
            title="Notes export"
            failureReason="Part of this zip file is damaged"
            source="upload"
            onMapColumns={vi.fn()}
          />
        </MemoryRouter>
      );
      expect(screen.queryByText(/On iPhone or iPad\?/)).toBeNull();
    } finally {
      restoreDevice();
    }
  });

  it.each([
    [
      'This zip file is incomplete — it ends before its file index, which usually means it was still downloading or syncing when it was uploaded. Wait for the download to finish, then upload it again.',
      'This zip is incomplete. It may still have been downloading or syncing. Wait until that finishes, then upload it again.',
    ],
    [
      'This upload is too large to process. Split it into smaller uploads and try again.',
      'This upload is too large to process. Split it into smaller uploads and try again.',
    ],
  ])('words the stored zip failure %s from its own copy', (reason, shown) => {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Notes export"
          failureReason={reason}
          source="upload"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(screen.getByText(shown)).toBeInTheDocument();
  });

  it.each([
    [
      'a ZIP over the decompressed budget',
      'This upload is too large to process — it decompresses to over 4.0 GB. Split it into smaller uploads and try again.',
    ],
    [
      'a ZIP over the entry ceiling',
      'This upload is too large to process — it holds over 200,000 files. Split it into smaller uploads and try again.',
    ],
    [
      'a ZIP over the in-memory text budget',
      'This upload is too large to process — it holds over 0.5 GB of text in memory. Split it into smaller uploads and try again.',
    ],
    [
      'an .xlsx over the workbook budget',
      'This upload is too large to process — it decompresses to over 0.5 GB. Split it into smaller uploads and try again.',
    ],
  ])(
    'gives %s that unpacked past the limit the next step',
    (_label, reason) => {
      render(
        <MemoryRouter>
          <ConversionResult
            variant="failed"
            title={null}
            failureReason={reason}
            source="upload"
            onMapColumns={vi.fn()}
          />
        </MemoryRouter>
      );
      expect(
        screen.getByText(
          'This upload is too large to process. Split it into smaller uploads and try again.'
        )
      ).toBeInTheDocument();
      expect(screen.queryByText(/decompresses|holds over/)).toBeNull();
    }
  );

  it('words a file over the free page limit from its own copy', () => {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Lecture scans"
          failureReason="This file has more than 100 pages, over the limit without a plan. Split it into parts of 100 pages or fewer and convert each one, or choose a plan to convert it in one go."
          source="upload"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(
      screen.getByText(
        'This file has more than 100 pages, over the limit without a plan. Split it into parts of 100 pages or fewer and convert each one, or choose a plan to convert it in one go.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/On iPhone or iPad\?/)).toBeNull();
  });

  it('words a damaged zip from its own copy, not the stored sentence', () => {
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Notes export"
          failureReason="Part of this zip file is damaged, so 2anki can't read it. Download or zip the files again, then upload the new zip."
          source="upload"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(
      screen.getByText(
        'Part of this zip is damaged. Download or zip the files again, then upload the new zip.'
      )
    ).toBeInTheDocument();
  });
});

describe('ConversionResult — a job refused because the picked AI provider is not offered', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('words the stored English reason in the reader language', () => {
    const storedReason =
      "The AI provider you picked isn't available right now. Nothing was sent and no credits were used. Pick another one on your account page.";
    render(
      <MemoryRouter>
        <ConversionResult
          variant="failed"
          title="Study notes"
          failureReason={storedReason}
          source="upload"
          onMapColumns={vi.fn()}
        />
      </MemoryRouter>
    );

    expect(
      screen.getByText(
        /Der KI-Anbieter, den du gewählt hast, ist gerade nicht verfügbar\./
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(storedReason)).toBeNull();
  });
});
