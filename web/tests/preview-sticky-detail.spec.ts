import { test, expect, type Page } from '@playwright/test';

const cards = Array.from({ length: 60 }, (_, index) => ({
  id: index + 1,
  ord: 0,
  templateName: 'Card 1',
  deckName: 'Capitals',
  deckPath: ['Capitals'],
  noteTypeName: 'Basic',
  css: '.card { font-family: sans-serif; }',
  front: `<div>Question ${index + 1}</div>`,
  back: `<div>Answer ${index + 1}</div>`,
}));

async function mockBackend(page: Page) {
  await page.route('**/api/**', (route) => {
    const url = route.request().url();
    const json = (body: unknown) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    if (url.includes('/api/users/debug/locals')) {
      return json({
        user: { id: 7 },
        locals: { owner: 7, patreon: false, subscriber: false },
        linked_email: '',
        freePrintAvailable: true,
      });
    }
    if (url.includes('/api/apkg/deck-key/meta')) {
      return json({
        totalCards: cards.length,
        decks: [
          { id: 1, fullName: 'Capitals', path: ['Capitals'], cardCount: 60 },
        ],
      });
    }
    if (url.includes('/api/apkg/deck-key/cards')) {
      return json({ cards, nextCursor: null, total: cards.length });
    }
    return json({});
  });
}

async function hasHorizontalScroll(page: Page) {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth
  );
}

test.describe('deck preview at desktop width', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('keeps the selected card in view while the list scrolls', async ({
    page,
  }) => {
    await mockBackend(page);
    await page.goto('/preview/apkg/deck-key');
    const panel = page.getByRole('region', { name: 'Selected card' });
    await expect(panel).toBeVisible();

    await page.mouse.wheel(0, 2500);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(
      1000
    );

    const topAfter = (await panel.boundingBox())?.y ?? -1;
    expect(topAfter).toBeGreaterThanOrEqual(0);
    expect(topAfter).toBeLessThanOrEqual(120);
    expect(await hasHorizontalScroll(page)).toBe(false);
  });

  test('picks a far row without moving the page', async ({ page }) => {
    await mockBackend(page);
    await page.goto('/preview/apkg/deck-key');
    const row = page.getByRole('button', { name: /Question 40/ });
    await row.scrollIntoViewIfNeeded();
    const scrollBefore = await page.evaluate(() => window.scrollY);

    await row.click();

    await expect(row).toHaveAttribute('aria-current', 'true');
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
    const panelTop =
      (await page.getByRole('region', { name: 'Selected card' }).boundingBox())
        ?.y ?? -1;
    expect(panelTop).toBeGreaterThanOrEqual(0);
    expect(panelTop).toBeLessThan(800);
  });
});

test.describe('deck preview on a phone', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('stacks the card under the list with no horizontal scroll', async ({
    page,
  }) => {
    await mockBackend(page);
    await page.goto('/preview/apkg/deck-key');
    await expect(
      page.getByRole('region', { name: 'Selected card' })
    ).toBeVisible();
    await page.mouse.wheel(0, 2500);
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeGreaterThan(0);
    expect(await hasHorizontalScroll(page)).toBe(false);
  });
});
