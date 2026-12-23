import { test, expect, type Page } from '@playwright/test';

const VIEWPORTS = [
  { width: 375, height: 812 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
];
const PAGES = ['/upload', '/'];
// Shift entries reach the observer after the frame that caused them paints.
const SETTLE_MS = 500;
// The drag prompt's own text box changes width when its words change; that
// scores 0.0000 and is not a move anyone sees.
const NOTICEABLE_SHIFT = 0.001;
const IDLE_CONTENT = '#upload-panel-local > [class*="stateContent"]';

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function mockSignedOutBackend(page: Page): Promise<void> {
  await page.route('**/api/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true }),
    })
  );
  await page.route('**/api/upload/mine**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
  );
  await page.route('**/api/upload/jobs**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
  );
  await page.route('**/api/users/debug/locals**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ user: null, locals: {}, features: {} }),
    })
  );
}

async function recordLayoutShifts(page: Page): Promise<void> {
  await page.addInitScript((minimum) => {
    const store = globalThis as unknown as { layoutShifts: string[] };
    store.layoutShifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const shift = entry as unknown as {
          value: number;
          hadRecentInput: boolean;
          sources?: { node: Node | null }[];
        };
        if (shift.hadRecentInput || shift.value < minimum) continue;
        const moved = (shift.sources ?? []).map(({ node }) => {
          const element = node instanceof Element ? node : node?.parentElement;
          return element == null
            ? 'removed node'
            : `${element.tagName.toLowerCase()}.${String(element.className)}`;
        });
        store.layoutShifts.push(
          `${shift.value.toFixed(4)} ${moved.join(', ')}`
        );
      }
    }).observe({ type: 'layout-shift', buffered: true });
  }, NOTICEABLE_SHIFT);
}

async function takeLayoutShifts(page: Page): Promise<string[]> {
  await page.waitForTimeout(SETTLE_MS);
  return page.evaluate(() => {
    const store = globalThis as unknown as { layoutShifts: string[] };
    const shifts = store.layoutShifts;
    store.layoutShifts = [];
    return shifts;
  });
}

async function idleContentBox(page: Page): Promise<Box> {
  return page.locator(IDLE_CONTENT).evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });
}

// Inter arrives from Google Fonts whenever the network allows and swaps in;
// held back, the page keeps its metric-matched fallback for the whole test.
async function holdBackGoogleFonts(page: Page): Promise<void> {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
}

async function openSignedOut(page: Page, path: string): Promise<void> {
  await holdBackGoogleFonts(page);
  await mockSignedOutBackend(page);
  await recordLayoutShifts(page);
  await page.goto(path);
  await expect(page.locator(IDLE_CONTENT)).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

for (const viewport of VIEWPORTS) {
  for (const path of PAGES) {
    test.describe(`${path} at ${viewport.width}x${viewport.height}`, () => {
      test.use({ viewport });

      test('the drop zone content stays put while the page settles', async ({
        page,
      }) => {
        await openSignedOut(page, path);
        const firstPaint = await idleContentBox(page);

        const shifts = await takeLayoutShifts(page);

        expect(await idleContentBox(page)).toEqual(firstPaint);
        expect(
          shifts.filter((shift) => shift.includes('stateContent'))
        ).toEqual([]);
      });

      test('dragging a file over the page moves nothing', async ({ page }) => {
        await openSignedOut(page, path);
        await takeLayoutShifts(page);
        const beforeDrag = await idleContentBox(page);
        const drag = await page.evaluateHandle(() => new DataTransfer());

        await page.dispatchEvent('body', 'dragenter', { dataTransfer: drag });
        await expect(page.getByText('Drop it right here')).toBeVisible();
        const duringDrag = await idleContentBox(page);
        const shiftsOnEnter = await takeLayoutShifts(page);

        await page.dispatchEvent('body', 'dragleave', { dataTransfer: drag });
        await expect(page.getByText('Drop your files here')).toBeVisible();
        const shiftsOnLeave = await takeLayoutShifts(page);

        expect(duringDrag).toEqual(beforeDrag);
        expect(await idleContentBox(page)).toEqual(beforeDrag);
        expect(shiftsOnEnter).toEqual([]);
        expect(shiftsOnLeave).toEqual([]);
      });
    });
  }
}
