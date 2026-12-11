import { test, expect, type Locator, type Page } from '@playwright/test';

async function mockSignedOutBackend(page: Page): Promise<void> {
  await page.route('**/api/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true }),
    })
  );
  await page.route('**/api/users/debug/locals**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ locals: {}, user: null, features: {} }),
    })
  );
  await page.route('**/api/settings/card-options**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([]),
    })
  );
  await page.route('**/api/settings/list**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [] }),
    })
  );
}

async function useLanguage(page: Page, language: string): Promise<void> {
  await page.addInitScript((value) => {
    localStorage.setItem('2anki-language', value);
  }, language);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box == null) {
    throw new Error('element has no box');
  }
  return box;
}

async function bannerButtons(banner: Locator) {
  const buttons = banner.getByRole('button');
  await expect(buttons).toHaveCount(2);
  return {
    first: await boxOf(buttons.nth(0)),
    second: await boxOf(buttons.nth(1)),
    labels: await buttons.allTextContents(),
  };
}

function insideViewport(
  box: { x: number; y: number; width: number; height: number },
  viewport: { width: number; height: number }
): boolean {
  return (
    box.x >= 0 &&
    box.y >= 0 &&
    box.x + box.width <= viewport.width &&
    box.y + box.height <= viewport.height
  );
}

async function bodyPaddingBottom(page: Page): Promise<number> {
  return page.evaluate(() =>
    Number.parseFloat(getComputedStyle(document.body).paddingBottom)
  );
}

for (const viewport of [
  { width: 320, height: 568 },
  { width: 360, height: 640 },
]) {
  test.describe(`cookie banner at ${viewport.width}px`, () => {
    test.use({ viewport });

    test('keeps both choices side by side, equal and on screen, and lets Choose files scroll clear', async ({
      page,
    }) => {
      await mockSignedOutBackend(page);
      await page.goto('/');
      const banner = page.getByTestId('cookie-banner');
      await expect(banner).toBeVisible();

      const { first, second, labels } = await bannerButtons(banner);
      expect(labels).toEqual(['Only necessary', 'Accept all']);
      expect(first.x).toBeLessThan(second.x);
      expect(Math.abs(first.width - second.width)).toBeLessThanOrEqual(1);
      expect(insideViewport(first, viewport)).toBe(true);
      expect(insideViewport(second, viewport)).toBe(true);

      const bannerBox = await boxOf(banner);
      expect(
        Math.abs(
          (await bodyPaddingBottom(page)) - (viewport.height - bannerBox.y)
        )
      ).toBeLessThanOrEqual(1);

      const choose = page.locator('[class*="chooseButton"]').first();
      const chooseBox = await boxOf(choose);
      const scrollNeeded = Math.max(
        0,
        chooseBox.y + chooseBox.height - bannerBox.y
      );
      await page.evaluate((y) => window.scrollTo(0, y), scrollNeeded);
      const scrolled = await boxOf(choose);
      const bannerAfterScroll = await boxOf(banner);
      expect(scrolled.y + scrolled.height).toBeLessThanOrEqual(
        bannerAfterScroll.y + 0.5
      );

      await page.getByRole('button', { name: 'Accept all' }).click();
      await expect(banner).toHaveCount(0);
      expect(await bodyPaddingBottom(page)).toBe(0);
    });
  });
}

test.describe('cookie banner with long labels at 320px', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  test('stacks the choices in the same order at equal width, both on screen', async ({
    page,
  }) => {
    await mockSignedOutBackend(page);
    await useLanguage(page, 'fr');
    await page.goto('/');
    const banner = page.getByTestId('cookie-banner');
    await expect(banner).toBeVisible();

    const { first, second, labels } = await bannerButtons(banner);
    expect(labels).toEqual(['Seulement les nécessaires', 'Tout accepter']);
    expect(first.y + first.height).toBeLessThanOrEqual(second.y);
    expect(Math.abs(first.width - second.width)).toBeLessThanOrEqual(1);
    expect(insideViewport(first, { width: 320, height: 568 })).toBe(true);
    expect(insideViewport(second, { width: 320, height: 568 })).toBe(true);
  });
});

test.describe('fixed save bar under the cookie banner at 360px', () => {
  test.use({ viewport: { width: 360, height: 640 } });

  test('sits above the banner on /card-options once there is something to save', async ({
    page,
  }) => {
    await mockSignedOutBackend(page);
    await page.goto('/card-options');
    const banner = page.getByTestId('cookie-banner');
    await expect(banner).toBeVisible();

    await page.locator('main input[type=text]').first().fill('Changed deck');
    const saveBar = page.locator('[class*="saveBar"]').first();
    await expect(saveBar).toBeVisible();

    const barBox = await boxOf(saveBar);
    const bannerBox = await boxOf(banner);
    expect(barBox.y + barBox.height).toBeLessThanOrEqual(bannerBox.y + 0.5);
  });
});
