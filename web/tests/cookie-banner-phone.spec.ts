import { test, expect, type Locator, type Page } from '@playwright/test';

const SIGNED_IN_LOCALS = {
  locals: { owner: 1, patreon: false, subscriber: false },
  user: { id: 1, name: 'Test User', email: 'test@example.com' },
  features: {},
};

const SIGNED_OUT_LOCALS = { locals: {}, user: null, features: {} };

async function json(page: Page, pattern: string, body: unknown): Promise<void> {
  await page.route(pattern, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    })
  );
}

async function mockBackend(page: Page, signedIn: boolean): Promise<void> {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await json(page, '**/api/**', { success: true });
  await json(
    page,
    '**/api/users/debug/locals**',
    signedIn ? SIGNED_IN_LOCALS : SIGNED_OUT_LOCALS
  );
  await json(page, '**/api/settings/card-options**', []);
  await json(page, '**/api/settings/list**', { items: [] });
  await json(page, '**/api/settings/find/**', null);
  await json(page, '**/api/rules/find/**', null);
  await json(page, '**/api/favorite**', []);
  await json(page, '**/api/mindmaps', {
    maps: [],
    access: {
      hasUnlimited: true,
      currentCount: 1,
      freeMapLimit: 3,
      maxNodesPerMap: 250,
      canUpgrade: false,
    },
  });
  await json(page, '**/api/mindmaps/map-1', {
    id: 'map-1',
    user_id: 1,
    title: 'Biology',
    data: {
      nodes: [{ id: 'n1', label: 'Cell', position: { x: 0, y: 0 } }],
      edges: [],
    },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  });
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

async function reserveProperty(page: Page): Promise<string> {
  return page.evaluate(() =>
    document.documentElement.style.getPropertyValue('--cookie-banner-reserve')
  );
}

async function expectAboveBanner(target: Locator, banner: Locator) {
  const targetBox = await boxOf(target);
  const bannerBox = await boxOf(banner);
  expect(targetBox.y + targetBox.height).toBeLessThanOrEqual(bannerBox.y + 0.5);
}

const PHONE = { isMobile: true, hasTouch: true };

for (const viewport of [
  { width: 320, height: 568 },
  { width: 360, height: 640 },
]) {
  test.describe(`cookie banner at ${viewport.width}px`, () => {
    test.use({ viewport, ...PHONE });

    test('shows both choices side by side, in order, equal and on screen', async ({
      page,
    }) => {
      await mockBackend(page, false);
      await page.goto('/');
      const banner = page.getByTestId('cookie-banner');
      await expect(banner).toBeVisible();

      const { first, second, labels } = await bannerButtons(banner);
      expect(labels).toEqual(['Only necessary', 'Accept all']);
      expect(first.x).toBeLessThan(second.x);
      expect(Math.abs(first.width - second.width)).toBeLessThanOrEqual(0.5);
      expect(insideViewport(first, viewport)).toBe(true);
      expect(insideViewport(second, viewport)).toBe(true);

      const bannerBox = await boxOf(banner);
      expect(
        Math.abs(
          (await bodyPaddingBottom(page)) - (viewport.height - bannerBox.y)
        )
      ).toBeLessThanOrEqual(1);

      await page.getByRole('button', { name: 'Accept all' }).click();
      await expect(banner).toHaveCount(0);
      expect(await bodyPaddingBottom(page)).toBe(0);
      expect(await reserveProperty(page)).toBe('');
    });

    for (const path of ['/', '/upload', '/pdf-to-anki']) {
      test(`lets Choose files on ${path} scroll clear of the banner`, async ({
        page,
      }) => {
        await mockBackend(page, false);
        await page.goto(path);
        const banner = page.getByTestId('cookie-banner');
        await expect(banner).toBeVisible();

        const choose = page
          .locator('[class*="chooseButton"]')
          .filter({ visible: true })
          .first();
        const chooseBox = await boxOf(choose);
        const bannerBox = await boxOf(banner);
        const scrollNeeded = Math.max(
          0,
          chooseBox.y + chooseBox.height - bannerBox.y
        );
        await page.evaluate((y) => window.scrollTo(0, y), scrollNeeded);

        await expectAboveBanner(choose, banner);
      });
    }
  });
}

test.describe('cookie banner with long labels at 320px', () => {
  test.use({ viewport: { width: 320, height: 568 }, ...PHONE });

  test('keeps French labels in order at equal width, wrapped inside the screen', async ({
    page,
  }) => {
    await mockBackend(page, false);
    await useLanguage(page, 'fr');
    await page.goto('/');
    const banner = page.getByTestId('cookie-banner');
    await expect(banner).toBeVisible();

    const { first, second, labels } = await bannerButtons(banner);
    expect(labels).toEqual(['Seulement les nécessaires', 'Tout accepter']);
    expect(first.x).toBeLessThan(second.x);
    expect(Math.abs(first.width - second.width)).toBeLessThanOrEqual(0.5);
    expect(insideViewport(first, { width: 320, height: 568 })).toBe(true);
    expect(insideViewport(second, { width: 320, height: 568 })).toBe(true);
  });

  test('stacks the choices in order without sideways overflow at 200% text', async ({
    page,
  }) => {
    await mockBackend(page, false);
    await useLanguage(page, 'fr');
    await page.goto('/');
    const banner = page.getByTestId('cookie-banner');
    await expect(banner).toBeVisible();
    await page.addStyleTag({ content: 'html { font-size: 200%; }' });

    const { first, second } = await bannerButtons(banner);
    expect(first.y + first.height).toBeLessThanOrEqual(second.y);
    expect(Math.abs(first.width - second.width)).toBeLessThanOrEqual(0.5);
    const overflow = await banner.evaluate((element) =>
      [element, ...element.querySelectorAll('button')].some(
        (node) => node.scrollWidth > node.clientWidth + 1
      )
    );
    expect(overflow).toBe(false);
  });
});

test.describe('fixed bars and full-height layouts at 360px', () => {
  test.use({ viewport: { width: 360, height: 640 }, ...PHONE });

  for (const signedIn of [false, true]) {
    test(`/card-options save bar sits above the banner (${signedIn ? 'signed in' : 'signed out'})`, async ({
      page,
    }) => {
      await mockBackend(page, signedIn);
      await page.goto('/card-options');
      const banner = page.getByTestId('cookie-banner');
      await expect(banner).toBeVisible();

      await page
        .getByRole('textbox', { name: 'Deck name' })
        .fill('Changed deck');
      const saveBar = page.locator('[class*="saveBar"]').first();
      await expect(saveBar).toBeVisible();

      await expectAboveBanner(saveBar, banner);
    });
  }

  test('/rules/:id save bar sits above the banner', async ({ page }) => {
    await mockBackend(page, true);
    await page.goto('/rules/page-1?type=page');
    const banner = page.getByTestId('cookie-banner');
    await expect(banner).toBeVisible();

    const save = page.getByRole('button', { name: /Save changes/ });
    await expect(save).toBeVisible();

    await expectAboveBanner(page.locator('[class*="saveBar"]').first(), banner);
  });

  test('Arabic mind map tools leave Fit view clear at 375px', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await useLanguage(page, 'ar');
    await mockBackend(page, true);
    const saves: string[] = [];
    page.on('request', (request) => {
      if (
        request.method() === 'PATCH' &&
        request.url().endsWith('/mindmaps/map-1')
      )
        saves.push(request.url());
    });
    await page.goto('/mindmaps/map-1');
    const fit = page.locator('.react-flow__controls-fitview');
    const add = page.getByRole('button', { name: 'أضف عقدة فرعية' });
    await expect(add).toBeVisible();
    await expectAboveBanner(add, page.getByTestId('cookie-banner'));
    const controls = await boxOf(page.locator('.react-flow__controls'));
    for (const action of [
      add,
      page.getByRole('button', { name: 'رتّب التخطيط', exact: true }),
    ]) {
      expect((await boxOf(action)).x).toBeGreaterThan(
        controls.x + controls.width
      );
    }
    await fit.tap();
    await expect(page.getByText('تم تحديث التخطيط')).toHaveCount(0);
    await expect(
      page.getByTestId('editor-canvas').locator('textarea')
    ).toHaveCount(0);
    expect(saves).toEqual([]);
  });

  test('/mindmaps/:id editor ends above the banner', async ({ page }) => {
    await mockBackend(page, true);
    await page.goto('/mindmaps/map-1');
    const banner = page.getByTestId('cookie-banner');
    await expect(banner).toBeVisible();

    const editor = page.locator('[class*="editorRoot"]').first();
    await expect(editor).toBeVisible();

    await expectAboveBanner(editor, banner);
  });
});

test.describe('cookie banner on desktop at 1280px', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('reserves the bar height and keeps the /card-options save bar above it', async ({
    page,
  }) => {
    await mockBackend(page, false);
    await page.goto('/card-options');
    const banner = page.getByTestId('cookie-banner');
    await expect(banner).toBeVisible();

    await page.getByRole('textbox', { name: 'Deck name' }).fill('Changed deck');
    const saveBar = page.locator('[class*="saveBar"]').first();
    await expect(saveBar).toBeVisible();

    const bannerBox = await boxOf(banner);
    expect(bannerBox.y + bannerBox.height).toBeCloseTo(800, 0);
    expect(bannerBox.width).toBeCloseTo(1280, 0);
    expect(bannerBox.height).toBeLessThanOrEqual(80);
    expect(
      Math.abs((await bodyPaddingBottom(page)) - bannerBox.height)
    ).toBeLessThanOrEqual(1);
    await expectAboveBanner(saveBar, banner);
  });
});
