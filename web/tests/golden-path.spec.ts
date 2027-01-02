import { test, expect, type Page } from '@playwright/test';

/**
 * Golden-path attestation spec.
 *
 * The browser-attestation merge gate (.claude/docs/browser-attestation.md)
 * asks every web/src change to confirm two things by hand: the golden path works
 * on localhost:3000, and there are no console errors at 375px. This spec makes
 * that confirmation a real run instead of an honor-system checkbox — it drives
 * the golden path at a 375px viewport with the backend mocked at the network
 * edge and fails on any console error or uncaught page error.
 *
 * Run it as the evidence behind the attestation checkboxes:
 *   pnpm --filter 2anki-web test:golden-path
 *
 * Deterministic: every /api/** call is fulfilled from a fixture, so no real
 * Notion/Stripe/backend and no secrets. Mocked at the edge per the testing
 * rules. It is intentionally NOT a merge blocker yet (see the rule's decision
 * note) — a flaky e2e must never wedge every web merge.
 */

// 375px — the width the attestation gate names.
test.use({ viewport: { width: 375, height: 812 } });

// Noise that is not our regression surface:
// - third-party widgets (hotjar, youtube, favicon)
// - "Failed to load resource: ... <status>" — a browser HTTP-status log, not an
//   app console.error. The anonymous landing legitimately gets 401 from the auth
//   probe (/api/users/debug/locals), which every real anon visitor hits too.
//   This sensor checks app JS health (render + no uncaught errors), not HTTP
//   status; a genuine app break still surfaces via pageerror or a real
//   console.error string.
const IGNORED_CONSOLE = [
  'hotjar',
  'youtube',
  'favicon',
  'failed to load resource',
];

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
}

function realErrors(errors: string[]): string[] {
  return errors.filter(
    (e) => !IGNORED_CONSOLE.some((n) => e.toLowerCase().includes(n))
  );
}

const AUTHED_LOCALS = {
  locals: {
    owner: 1,
    patreon: false,
    subscriber: false,
    subscriptionInfo: {
      active: false,
      email: 'test@example.com',
      linked_email: 'test@example.com',
    },
  },
  linked_email: 'test@example.com',
  user: { id: 1, name: 'Test User', email: 'test@example.com' },
  features: {},
};

async function mockBackend(page: Page): Promise<void> {
  // Catch-all FIRST — Playwright matches routes in reverse registration order,
  // so specific mocks registered after this one take precedence (web/CLAUDE.md).
  await page.route('**/api/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true }),
    })
  );
  await page.route('**/api/upload/mine**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    })
  );
  await page.route('**/api/upload/jobs**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    })
  );
  await page.route('**/api/favorite/mine**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    })
  );
}

test.describe('golden path @golden', () => {
  test('landing renders without console errors at 375px', async ({ page }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not authenticated' }),
      })
    );

    await page.goto('/');

    await expect(page).toHaveTitle(/2anki/);
    const hero = page.locator('h1');
    await expect(hero).toBeVisible();
    await expect(hero).toContainText('Anki');

    await page.waitForLoadState('networkidle');
    expect(realErrors(errors)).toEqual([]);
  });

  test('signed-in dashboard renders without console errors at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(AUTHED_LOCALS),
      })
    );

    await page.goto('/');

    await expect(page.locator('body')).toBeVisible({ timeout: 10_000 });
    await page.waitForLoadState('networkidle');
    expect(realErrors(errors)).toEqual([]);
  });
  test('My decks names the file Claude made no cards from at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(AUTHED_LOCALS),
      })
    );
    await page.route('**/api/upload/mine**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 9,
            owner: 1,
            key: 'owner-1-notes.apkg',
            filename: 'notes.apkg',
            object_id: null,
            size_mb: 1,
            created_at: new Date().toISOString(),
            source: null,
            dropped_image_count: null,
            image_drop_reason: null,
            empty_back_count: null,
            skipped_ai_files: [{ name: 'week 3.pdf', reason: 'declined' }],
          },
        ]),
      })
    );

    for (const emptyList of [
      '**/api/upload/dropbox/mine**',
      '**/api/upload/google_drive/mine**',
      '**/api/shares**',
    ]) {
      await page.route(emptyList, (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([]),
        })
      );
    }

    await page.goto('/downloads');

    await expect(
      page.getByText(
        'No cards came from 1 file. The other files are in this deck.'
      )
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByRole('listitem').filter({ hasText: 'week 3.pdf' })
    ).toContainText('The AI declined it.');
    await page.waitForLoadState('networkidle');
    expect(realErrors(errors)).toEqual([]);
  });

  test('account opens on the profile and keeps controls reachable at 375px', async ({
    page,
  }, info) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        json: {
          ...AUTHED_LOCALS,
          locals: {
            owner: 1,
            subscriber: false,
            patreon: false,
            subscriptionInfo: null,
          },
          user: {
            ...AUTHED_LOCALS.user,
            email:
              'long-account-name-for-layout-testing@privaterelay.appleid.com',
          },
          aiProviders: { offered: ['anthropic', 'openai'], chosen: 'openai' },
        },
      })
    );
    await page.route('**/api/users/usage**', (route) =>
      route.fulfill({
        json: { cards_used: 36, cards_limit: 65, unlimited: false },
      })
    );
    await page.goto('/account');
    const plan = page.getByRole('region', { name: 'Plan and billing' });
    await expect(plan).toContainText('36 / 65 cards this month');
    await expect(
      page.getByRole('heading', { name: 'Account', exact: true })
    ).toBeInViewport();
    const security = page.getByRole('region', { name: 'Security' });
    const remove = security.getByRole('button', {
      name: 'Delete account',
      exact: true,
    });
    await expect(remove).not.toBeFocused();
    const preferences = page.getByRole('region', { name: 'Preferences' });
    await expect(
      preferences.getByRole('combobox', { name: 'Language' })
    ).toBeVisible();
    await expect(
      preferences.getByRole('radio', { name: /OpenAI/ })
    ).toBeChecked();
    await expect(
      page.getByRole('link', { name: 'support@2anki.net' })
    ).toHaveAttribute('href', 'mailto:support@2anki.net');
    const providers = preferences.getByRole('button', {
      name: 'Provider details',
    });
    const maker = preferences.getByText('Made by OpenAI.');
    await expect(maker).toBeHidden();
    await providers.click();
    await expect(maker).toBeVisible();
    await expect(
      preferences.getByRole('radio', { name: 'OpenAI' })
    ).toBeChecked();
    await info.attach('Account at phone width', {
      body: await page.screenshot({ fullPage: true }),
      contentType: 'image/png',
    });
    const change = page.getByRole('button', { name: 'Change email' });
    await change.click();
    await expect(page.getByLabel('New email', { exact: true })).toBeFocused();
    await page
      .getByRole('form', { name: 'Change email' })
      .getByRole('button', { name: 'Cancel' })
      .click();
    await expect(change).toBeFocused();
    await plan.getByRole('button', { name: 'Link a subscription' }).click();
    await expect(plan.getByLabel('Email you paid with')).toBeVisible();
    for (const region of [plan, preferences, security]) {
      expect(
        await region.evaluate((node) => node.scrollWidth <= node.clientWidth)
      ).toBe(true);
    }
    await remove.click();
    const dialog = page.getByRole('dialog', { name: 'Delete account?' });
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(remove).toBeFocused();
    await expect(page).toHaveURL(/\/account$/);
    expect(realErrors(errors)).toEqual([]);
  });

  test('account page for an active subscriber links the billing portal at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...AUTHED_LOCALS,
          locals: {
            ...AUTHED_LOCALS.locals,
            subscriber: true,
            planSource: 'stripe',
            subscriptionInfo: {
              active: true,
              email: 'test@example.com',
              linked_email: 'test@example.com',
            },
          },
        }),
      })
    );
    await page.route('**/api/users/subscription-status**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          subscriptions: [
            {
              id: 'sub_golden',
              status: 'active',
              created: 1_700_000_000,
              cancel_at_period_end: false,
              current_period_end: 1_893_456_000,
              cancel_at: null,
              canceled_at: null,
              paused_until: null,
              plan: { amount: 799, currency: 'usd', interval: 'month' },
            },
          ],
        }),
      })
    );

    await page.goto('/account');

    const portalLink = page.getByRole('link', {
      name: 'Update payment details',
    });
    await expect(portalLink).toBeVisible({ timeout: 10_000 });
    await expect(portalLink).toHaveAttribute('target', '_blank');
    await expect(
      page.getByRole('button', { name: 'Cancel subscription' })
    ).toBeVisible();
    expect(realErrors(errors)).toEqual([]);
  });

  test('account page for a past_due subscriber offers Update payment and Cancel at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...AUTHED_LOCALS,
          locals: {
            ...AUTHED_LOCALS.locals,
            subscriber: true,
            planSource: 'stripe',
            subscriptionInfo: {
              active: true,
              email: 'test@example.com',
              linked_email: 'test@example.com',
            },
          },
        }),
      })
    );
    await page.route('**/api/users/subscription-status**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          subscriptions: [
            {
              id: 'sub_past_due',
              status: 'past_due',
              created: 1_700_000_000,
              cancel_at_period_end: false,
              current_period_end: 1_893_456_000,
              cancel_at: null,
              canceled_at: null,
              paused_until: null,
              cancellation_reason: null,
              plan: { amount: 799, currency: 'usd', interval: 'month' },
            },
          ],
        }),
      })
    );

    await page.goto('/account');

    await expect(page.getByText("Your payment didn't go through")).toBeVisible({
      timeout: 10_000,
    });
    const portalLink = page.getByRole('link', {
      name: 'Update payment details',
    });
    await expect(portalLink).toBeVisible();
    await expect(portalLink).toHaveAttribute('target', '_blank');
    await expect(
      page.getByRole('button', { name: 'Cancel subscription' })
    ).toBeVisible();
    expect(realErrors(errors)).toEqual([]);
  });

  test('a pass return whose AI preview Claude declines says so at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not authenticated' }),
      })
    );
    await page.route('**/api/upload/claim/pass', (route) =>
      route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'no_held_deck' }),
      })
    );
    await page.route('**/api/upload/ai-preview/resume', (route) =>
      route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'claude_refusal' }),
      })
    );

    await page.goto('/upload?pass_session=cs_test_declined');

    await expect(
      page.getByText(
        'The AI declined to make cards from that file. Turn AI off and drop it again to make a deck from its structure.'
      )
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByText(/We couldn't find cards in that file/)
    ).toHaveCount(0);
    expect(realErrors(errors)).toEqual([]);
  });

  test('a signed-out pass return delivers the held deck without a re-upload at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not authenticated' }),
      })
    );
    await page.route('**/api/upload/ai-preview/resume', (route) =>
      route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'no_ai_preview' }),
      })
    );
    const claimTokens: (string | undefined)[] = [];
    await page.route('**/api/upload/claim/pass', (route) => {
      claimTokens.push(route.request().headers()['x-pass-token']);
      return route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'application/apkg',
          'X-Card-Count': '150',
          'File-Name': 'notes',
          'Access-Control-Expose-Headers': 'File-Name, X-Card-Count',
        },
        body: 'APKG',
      });
    });

    await page.goto('/upload?pass_session=cs_test_held');

    await expect(page.locator('output[aria-live="polite"]').first()).toHaveText(
      'Your deck is ready: 150 cards.',
      { timeout: 10_000 }
    );
    expect(claimTokens).toEqual(['cs_test_held']);
    await expect(page.getByText(/Drop your file again/)).toHaveCount(0);
    expect(realErrors(errors)).toEqual([]);
  });

  test('the held-deck gate over a free month leads with the Day Pass at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not authenticated' }),
      })
    );
    await page.route('**/api/upload/file', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          kind: 'held',
          cardCount: 21,
          cardsHeldBack: 163,
          totalCards: 184,
          deckName: 'Organic Chemistry Ch. 4',
          savedForHours: 24,
        }),
      })
    );

    await page.goto('/upload');
    await page.setInputFiles('#pakker', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('notes'),
    });

    await expect(
      page.getByText('Organic Chemistry Ch. 4', { exact: true })
    ).toBeVisible({
      timeout: 10_000,
    });
    await expect(
      page.getByText('All 184 cards are ready', { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText('Saved for 24 hours.', { exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: /^Get Day Pass · / })
    ).toBeVisible();
    await expect(
      page.getByRole('link', {
        name: 'Or create a free account for the first 100 cards',
      })
    ).toBeVisible();
    const scrollWidth = await page.evaluate(
      () => document.documentElement.scrollWidth
    );
    expect(scrollWidth).toBeLessThanOrEqual(376);
    expect(realErrors(errors)).toEqual([]);
  });

  for (const arm of ['pass_first', 'control'] as const) {
    test(`the held-deck gate for the ${arm} arm of the pass-first test renders its wall and names the arm at 375px`, async ({
      page,
    }) => {
      const errors = collectConsoleErrors(page);
      const gateShown: unknown[] = [];
      await mockBackend(page);
      await page.route('**/api/events/track', async (route) => {
        const body = route.request().postDataJSON() as {
          name: string;
          props?: unknown;
        };
        if (body.name === 'anonymous_partial_gate_shown') {
          gateShown.push(body.props);
        }
        await route.fulfill({ status: 204 });
      });
      await page.route('**/api/users/debug/locals**', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ locals: {}, user: {}, features: {} }),
        })
      );
      await page.route('**/api/upload/file', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            kind: 'held',
            cardCount: 21,
            cardsHeldBack: 163,
            totalCards: 184,
            deckName: 'Organic Chemistry Ch. 4',
            savedForHours: 24,
            dayPassCard: true,
            passFirstArm: arm,
          }),
        })
      );

      await page.goto('/upload');
      await page.setInputFiles('#pakker', {
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('notes'),
      });

      if (arm === 'pass_first') {
        await expect(
          page.getByText('184 cards ready', { exact: true })
        ).toBeVisible({ timeout: 10_000 });
        await expect(
          page.getByRole('button', { name: /Semester Pass/ })
        ).toBeVisible();
        await expect(
          page.getByRole('link', {
            name: 'Create a free account for the first 21 cards',
          })
        ).toBeVisible();
      } else {
        await expect(
          page.getByText('All 184 cards are ready', { exact: true })
        ).toBeVisible({ timeout: 10_000 });
        await expect(
          page.getByRole('button', { name: /Semester Pass/ })
        ).toHaveCount(0);
      }
      await expect
        .poll(() => gateShown)
        .toEqual([{ cards_held_back: 163, pass_first_arm: arm }]);
      const scrollWidth = await page.evaluate(
        () => document.documentElement.scrollWidth
      );
      expect(scrollWidth).toBeLessThanOrEqual(376);
      expect(realErrors(errors)).toEqual([]);
    });
  }

  test('a held deck that fits a free month offers sign-up and no first-cards download at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not authenticated' }),
      })
    );
    await page.route('**/api/upload/file', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          kind: 'held',
          cardCount: 21,
          cardsHeldBack: 63,
          totalCards: 84,
          deckName: 'Organic Chemistry Ch. 4',
          savedForHours: 24,
          previewCardsArm: 'treatment',
          previewCards: true,
        }),
      })
    );

    await page.goto('/upload');
    await page.setInputFiles('#pakker', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('notes'),
    });

    await expect(
      page.getByText('All 84 cards are ready', { exact: true })
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByText(/^Create a free account to download them\./)
    ).toBeVisible();
    await expect(
      page.getByRole('link', { name: /Download the first/ })
    ).toHaveCount(0);
    const scrollWidth = await page.evaluate(
      () => document.documentElement.scrollWidth
    );
    expect(scrollWidth).toBeLessThanOrEqual(376);
    expect(realErrors(errors)).toEqual([]);
  });

  test('the Day Pass card lead names the held deck and its expiry at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not authenticated' }),
      })
    );
    await page.route('**/api/upload/file', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          kind: 'held',
          cardCount: 21,
          cardsHeldBack: 163,
          totalCards: 184,
          deckName: 'Organic Chemistry Ch. 4',
          savedForHours: 24,
          dayPassCard: true,
        }),
      })
    );

    await page.goto('/upload');
    await page.setInputFiles('#pakker', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('notes'),
    });

    await expect(
      page.getByText('Organic Chemistry Ch. 4', { exact: true })
    ).toBeVisible({
      timeout: 10_000,
    });
    await expect(
      page.getByText('All 184 cards are ready', { exact: true })
    ).toBeVisible();
    await expect(
      page.getByText('Saved for 24 hours.', { exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Get all 184 cards now' })
    ).toBeVisible();
    const scrollWidth = await page.evaluate(
      () => document.documentElement.scrollWidth
    );
    expect(scrollWidth).toBeLessThanOrEqual(376);
    expect(realErrors(errors)).toEqual([]);
  });

  test('a held deck in a browser that dropped the anon id cookie says to sign up first at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not authenticated' }),
      })
    );
    await page.route('**/api/upload/file', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          kind: 'held',
          cardCount: 21,
          cardsHeldBack: 163,
          totalCards: 184,
          deckName: 'Organic Chemistry Ch. 4',
          savedForHours: 24,
          dayPassCard: true,
          cookieMinted: true,
        }),
      })
    );

    await page.goto('/upload');
    await page.setInputFiles('#pakker', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('notes'),
    });

    await expect(
      page.getByText(
        "This browser can't keep your deck. Sign up first, then upload again.",
        { exact: true }
      )
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(/Saved for/)).toHaveCount(0);
    await expect(
      page.getByText(
        'After paying, drop the file again to get all 184 cards.',
        { exact: true }
      )
    ).toBeVisible();
    const scrollWidth = await page.evaluate(
      () => document.documentElement.scrollWidth
    );
    expect(scrollWidth).toBeLessThanOrEqual(376);
    expect(realErrors(errors)).toEqual([]);
  });

  test('a deck of blank-back cards says how to lay out answers at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not authenticated' }),
      })
    );
    await page.route('**/api/upload/file', (route) =>
      route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'application/apkg',
          'X-Card-Count': '6',
          'X-Blank-Back-Count': '6',
          'File-Name': 'notes',
          'Access-Control-Expose-Headers':
            'File-Name, X-Card-Count, X-Blank-Back-Count',
        },
        body: 'APKG',
      })
    );

    await page.goto('/upload');
    await page.setInputFiles('#pakker', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Only a line'),
    });

    await expect(
      page.getByText(/6 cards have no answer, so their backs are blank\./)
    ).toBeVisible({ timeout: 10_000 });
    const scrollWidth = await page.evaluate(
      () => document.documentElement.scrollWidth
    );
    expect(scrollWidth).toBeLessThanOrEqual(376);
    expect(realErrors(errors)).toEqual([]);
  });

  test('a cut deck says how many answerless lines were left out at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not authenticated' }),
      })
    );
    await page.route('**/api/upload/file', (route) =>
      route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'application/apkg',
          'X-Card-Count': '21',
          'X-Cards-Left-Out': '13',
          'File-Name': 'notes',
          'Access-Control-Expose-Headers':
            'File-Name, X-Card-Count, X-Cards-Left-Out',
        },
        body: 'APKG',
      })
    );

    await page.goto('/upload');
    await page.setInputFiles('#pakker', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Only a line'),
    });

    await expect(
      page.getByText(
        /13 more lines were past the free limit and had no answer, so they aren't in this deck\./
      )
    ).toBeVisible({ timeout: 10_000 });
    const scrollWidth = await page.evaluate(
      () => document.documentElement.scrollWidth
    );
    expect(scrollWidth).toBeLessThanOrEqual(376);
    expect(realErrors(errors)).toEqual([]);
  });

  test('a deck-builder crash shows the translated crash copy at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not authenticated' }),
      })
    );
    await page.route('**/api/upload/file', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 'deck_builder_crash',
          message: 'English server text',
        }),
      })
    );

    await page.goto('/upload');
    await page.setInputFiles('#pakker', {
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Only a line'),
    });

    await expect(
      page.getByText('Something broke on our end building this deck.')
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('English server text')).toHaveCount(0);
    expect(realErrors(errors)).toEqual([]);
  });

  test('a partly recovered zip says files may be missing at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not authenticated' }),
      })
    );
    await page.route('**/api/upload/file', (route) =>
      route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'application/apkg',
          'X-Card-Count': '21',
          'X-Warning': 'English server text',
          'X-Warning-Code': 'zip-partly-recovered',
          'File-Name': 'notes',
          'Access-Control-Expose-Headers':
            'File-Name, X-Card-Count, X-Warning, X-Warning-Code',
        },
        body: 'APKG',
      })
    );

    await page.goto('/upload');
    await page.setInputFiles('#pakker', {
      name: 'notes.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from('PK not really a zip'),
    });

    await expect(
      page.getByText(
        "Part of this zip couldn't be read, so some files may be missing. Download or zip the files again, then upload the new zip."
      )
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('English server text')).toHaveCount(0);
    const scrollWidth = await page.evaluate(
      () => document.documentElement.scrollWidth
    );
    expect(scrollWidth).toBeLessThanOrEqual(376);
    expect(realErrors(errors)).toEqual([]);
  });

  test('a damaged zip shows the damaged-zip copy, not the server text, at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Not authenticated' }),
      })
    );
    await page.route('**/api/upload/file', (route) =>
      route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 'zip_damaged',
          message: 'English server text',
        }),
      })
    );

    await page.goto('/upload');
    await page.setInputFiles('#pakker', {
      name: 'notes.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from('PK not really a zip'),
    });

    await expect(page.getByText('Part of this zip is damaged.')).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText('English server text')).toHaveCount(0);
    expect(realErrors(errors)).toEqual([]);
  });

  test('a photo with nothing to study says it was read, not unclear, at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(AUTHED_LOCALS),
      })
    );
    await page.route('**/api/upload/file', (route) =>
      route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({
          code: 'no_cards_generated',
          message: 'English server text',
        }),
      })
    );

    await page.goto('/upload');
    await expect(
      page.getByRole('button', { name: /Account menu/ })
    ).toBeVisible({ timeout: 10_000 });
    await page.setInputFiles('#pakker', {
      name: 'screenshot.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
      ),
    });

    await expect(
      page.getByText(
        'Read the photo, but found nothing in it to turn into cards.'
      )
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByText('Try a photo with more to study.')
    ).toBeVisible();
    await expect(page.getByText('English server text')).toHaveCount(0);
    await expect(page.getByText(/clearer/)).toHaveCount(0);
    expect(realErrors(errors)).toEqual([]);
  });

  test('the signed-in limit wall leads with the passes at 375px', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(AUTHED_LOCALS),
      })
    );

    await page.goto('/limit');

    await expect(
      page.getByRole('heading', {
        level: 1,
        name: "You've reached your monthly limit",
      })
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByRole('list', { name: 'Every pass includes' })
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: /^Get Day Pass · / })
    ).toBeVisible();
    await expect(page.getByText(/Converting every month\?/)).toBeVisible();
    const scrollWidth = await page.evaluate(
      () => document.documentElement.scrollWidth
    );
    expect(scrollWidth).toBeLessThanOrEqual(376);
    await page.waitForLoadState('networkidle');
    expect(realErrors(errors)).toEqual([]);
  });
});

test.describe('mind map touch controls', () => {
  test.use({ hasTouch: true });
  test('mind maps start with a topic and accept a branch at 375px', async ({
    page,
  }, info) => {
    const errors = collectConsoleErrors(page);
    await mockBackend(page);
    await page.route('**/api/users/debug/locals**', (route) =>
      route.fulfill({ json: AUTHED_LOCALS })
    );
    const map = {
      id: 'cell',
      title: 'Cell',
      data: {
        nodes: [{ id: 'root', label: 'Cell', position: { x: 0, y: 0 } }],
        edges: [],
      },
      updated_at: '2026-12-01T00:00:00Z',
    };
    let created = false;
    await page.route('**/api/mindmaps', async (route) => {
      if (route.request().method() === 'POST') {
        created = route.request().postDataJSON().title === map.title;
        await route.fulfill({ status: 201, json: map });
        return;
      }
      await route.fulfill({
        json: {
          maps: created ? [map] : [],
          access: {
            hasUnlimited: false,
            currentCount: Number(created),
            freeMapLimit: 3,
            maxNodesPerMap: 50,
            canUpgrade: true,
          },
        },
      });
    });
    await page.route('**/api/mindmaps/cell', async (route) => {
      if (route.request().method() === 'PATCH')
        Object.assign(map, route.request().postDataJSON());
      await route.fulfill({ json: map });
    });

    await page.goto('/mindmaps');
    await page.getByRole('button', { name: 'Only necessary' }).click();
    await page.getByRole('textbox', { name: 'Topic (optional)' }).fill('Cell');
    await info.attach('New mind map', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await page.getByRole('button', { name: 'New map', exact: true }).click();
    const add = page.getByRole('button', { name: 'Add child', exact: true });
    await expect(add).toBeInViewport();
    expect(created).toBe(true);
    await add.tap();
    const node = page.getByTestId('editor-canvas').locator('textarea');
    await expect(node).toBeFocused();
    await expect(node).toBeInViewport();
    await node.fill('Nucleus');
    await node.press('Enter');
    await page
      .getByRole('button', { name: 'Download deck', exact: true })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Download deck' });
    await expect(
      dialog.getByRole('textbox', { name: 'Deck name' })
    ).toHaveValue('Cell');
    await expect(dialog.getByText('1 card', { exact: true })).toBeVisible();
    await expect(
      dialog.getByRole('button', { name: 'Download deck' })
    ).toBeInViewport();
    await info.attach('Mind map export', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await dialog.getByRole('button', { name: 'Cancel' }).tap();
    await expect
      .poll(() => map.data.nodes.map((n) => n.label))
      .toEqual(['Cell', 'Nucleus']);
    await page.reload();
    const canvas = page.getByTestId('editor-canvas');
    await canvas.getByText('Nucleus', { exact: true }).tap();
    await add.tap();
    await expect(node).toBeFocused();
    await node.fill('DNA');
    await node.press('Enter');
    await expect
      .poll(() => map.data.nodes.map((n) => n.label))
      .toEqual(['Cell', 'Nucleus', 'DNA']);
    expect(map.data.edges).toContainEqual({
      source: map.data.nodes[1].id,
      target: map.data.nodes[2].id,
    });
    await page.keyboard.press('Backspace');
    await expect
      .poll(() => map.data.nodes.map((n) => n.label))
      .toEqual(['Cell', 'Nucleus']);
    await page.reload();
    await expect(canvas.getByText('Nucleus', { exact: true })).toBeVisible();
    const edge = canvas.locator('.react-flow__edge');
    // A horizontal SVG edge has a zero-height bounding box. Select it by keyboard.
    await edge.press('Enter');
    await expect(edge).toHaveClass(/selected/);
    await page.evaluate(() => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', 'Pasted node');
      document.body.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, clipboardData })
      );
    });
    await expect(
      canvas.getByText('Pasted node', { exact: true })
    ).toBeVisible();
    await expect(edge).not.toHaveClass(/selected/);
    await page.keyboard.press('Backspace');
    await expect(canvas.getByText('Pasted node', { exact: true })).toHaveCount(
      0
    );
    await expect(edge).toHaveCount(1);

    await page.route('**/api/mindmaps/cell/images', (route) =>
      route.fulfill({
        status: 201,
        json: { url: '/mascot/navbar-logo.png', width: 80, height: 28 },
      })
    );
    await edge.press('Enter');
    await expect(edge).toHaveClass(/selected/);
    await page.evaluate(() => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(
        new File(['test image'], 'example.png', { type: 'image/png' })
      );
      document.body.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, clipboardData })
      );
    });
    await expect(canvas.locator('.react-flow__node img')).toHaveCount(1);
    await expect(edge).not.toHaveClass(/selected/);
    await page.keyboard.press('Backspace');
    await expect(canvas.locator('.react-flow__node img')).toHaveCount(0);
    await expect(edge).toHaveCount(1);

    await page.getByRole('button', { name: 'Add node', exact: true }).tap();
    await expect(node).toBeFocused();
    await node.fill('Membrane');
    await node.press('Enter');
    await expect
      .poll(() => map.data.nodes.map((n) => n.label))
      .toEqual(['Cell', 'Nucleus', 'Membrane']);
    expect(map.data.edges).toEqual([
      { source: 'root', target: map.data.nodes[1].id },
    ]);
    const leaf = canvas.getByText('Membrane', { exact: true });
    await leaf.click({ modifiers: ['ControlOrMeta'] });
    await expect(canvas.locator('.react-flow__node.selected')).toHaveCount(0);
    await page.keyboard.press('Backspace');
    await expect(leaf).toBeVisible();
    expect(realErrors(errors)).toEqual([]);
  });
});
