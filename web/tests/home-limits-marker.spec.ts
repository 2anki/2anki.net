import { test, expect, type CDPSession, type Page } from '@playwright/test';
import { SUPPORTED_LANGUAGES } from '../src/lib/i18n/supportedLanguages';

type Box = { left: number; right: number; width: number; height: number };

type CdpNode = {
  nodeId: number;
  children?: CdpNode[];
  pseudoType?: string;
  pseudoElements?: CdpNode[];
};

const LIMITS = 'section[aria-labelledby="home-plans-title"] details';
const LIMITS_SUMMARY = `${LIMITS} > summary`;
const FAQ = 'section[aria-labelledby="home-faq-title"] details';
const FAQ_CLOSED_SUMMARY = `${FAQ}:not([open]) > summary`;
const FAQ_OPEN_SUMMARY = `${FAQ}[open] > summary`;

async function mockBackend(page: Page): Promise<void> {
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
      body: JSON.stringify({ user: {}, locals: {}, features: {} }),
    })
  );
}

function toBox(quad: number[]): Box {
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  return {
    left,
    right,
    width: right - left,
    height: Math.max(...ys) - Math.min(...ys),
  };
}

function findNode(root: CdpNode, nodeId: number): CdpNode {
  const stack: CdpNode[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current == null) break;
    if (current.nodeId === nodeId) return current;
    stack.push(...(current.children ?? []));
  }
  throw new Error(`node ${nodeId} is not in the DOM tree`);
}

async function boxOf(cdp: CDPSession, nodeId: number): Promise<number[]> {
  const { model } = await cdp.send('DOM.getBoxModel', { nodeId });
  return model.content;
}

async function summaryAndMarker(
  page: Page,
  selector: string
): Promise<{ summary: Box; marker: Box }> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = (await cdp.send('DOM.getDocument', {
      depth: -1,
    })) as { root: CdpNode };
    const { nodeId } = await cdp.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector,
    });
    const after = findNode(root, nodeId).pseudoElements?.find(
      (pseudo) => pseudo.pseudoType === 'after'
    );
    if (after == null) throw new Error(`${selector} has no ::after marker`);
    return {
      summary: toBox(await boxOf(cdp, nodeId)),
      marker: toBox(await boxOf(cdp, after.nodeId)),
    };
  } finally {
    await cdp.detach();
  }
}

async function strokes(page: Page, selector: string): Promise<string> {
  return page
    .locator(selector)
    .first()
    .evaluate((el) => getComputedStyle(el, '::after').backgroundSize);
}

const LOCALES = SUPPORTED_LANGUAGES;

const THEMES = ['light', 'dark', 'gold', 'purple', 'hotpink'] as const;

async function openHome(page: Page): Promise<void> {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockBackend(page);
  await page.goto('/');
  await expect(page.locator(LIMITS_SUMMARY)).toBeVisible();
  await expect(page.locator(FAQ_CLOSED_SUMMARY).first()).toBeVisible();
}

async function expectMarkerAtInlineEndEdge(page: Page): Promise<void> {
  const { summary, marker } = await summaryAndMarker(page, LIMITS_SUMMARY);
  const direction = await page.evaluate(() => document.documentElement.dir);
  const gapToInlineEnd =
    direction === 'rtl'
      ? marker.left - summary.left
      : summary.right - marker.right;
  expect(gapToInlineEnd).toBeLessThanOrEqual(2);
}

for (const locale of LOCALES) {
  test.describe(`home plan limits in ${locale}`, () => {
    test.use({ locale });

    test('the plus marker sits at the inline end of the row', async ({
      page,
    }) => {
      await openHome(page);
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
      expect(await page.evaluate(() => document.documentElement.dir)).toBe(
        locale === 'ar' ? 'rtl' : ''
      );
      await expectMarkerAtInlineEndEdge(page);
    });
  });
}

for (const theme of THEMES) {
  test(`the plus marker sits at the right edge in the ${theme} theme`, async ({
    page,
  }) => {
    await page.addInitScript((value) => {
      localStorage.setItem('2anki-theme', value);
    }, theme);
    await openHome(page);
    expect(
      await page.evaluate(
        () => document.documentElement.dataset.theme ?? 'light'
      )
    ).toBe(theme);
    await expectMarkerAtInlineEndEdge(page);
  });
}

test('the plus marker sits at the right edge at 1280px', async ({ page }) => {
  await openHome(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator(LIMITS_SUMMARY)).toBeVisible();
  await expectMarkerAtInlineEndEdge(page);
});

test.describe('home plan limits disclosure at 375px', () => {
  test.beforeEach(async ({ page }) => {
    await openHome(page);
  });

  test('the plus marker is drawn like the FAQ plus', async ({ page }) => {
    const limits = await summaryAndMarker(page, LIMITS_SUMMARY);
    const faq = await summaryAndMarker(page, FAQ_CLOSED_SUMMARY);
    expect(limits.marker.width).toBe(faq.marker.width);
    expect(limits.marker.height).toBe(faq.marker.height);
    expect(await strokes(page, LIMITS_SUMMARY)).toBe(
      await strokes(page, FAQ_CLOSED_SUMMARY)
    );
  });

  test('opening it shows the FAQ minus', async ({ page }) => {
    await page.locator(LIMITS_SUMMARY).click();
    await expect(page.locator(LIMITS)).toHaveAttribute('open', '');
    expect(await strokes(page, LIMITS_SUMMARY)).toBe(
      await strokes(page, FAQ_OPEN_SUMMARY)
    );
  });

  test('the row keeps its 44px touch target', async ({ page }) => {
    const box = await page.locator(LIMITS_SUMMARY).boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  });
});
