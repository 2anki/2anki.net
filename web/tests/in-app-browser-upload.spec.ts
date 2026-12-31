import { test, expect, type Page } from '@playwright/test';

const INSTAGRAM_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 360.0.0.0';
const ANDROID_WEBVIEW =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36';
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const NOTICE = /can't save your deck to your phone/;

async function mockBackend(page: Page): Promise<void> {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await page.route('**/api/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true }),
    })
  );
  for (const list of ['**/api/upload/mine**', '**/api/upload/jobs**']) {
    await page.route(list, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
    );
  }
  await page.route('**/api/users/debug/locals**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ locals: {}, user: null, features: {} }),
    })
  );
}

async function sidewaysScroll(page: Page): Promise<number> {
  return page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  );
}

for (const [browser, userAgent, opensIn] of [
  ['an Instagram in-app browser on iPhone', INSTAGRAM_IPHONE, 'Safari'],
  ['an Android WebView', ANDROID_WEBVIEW, 'Chrome'],
] as const) {
  test.describe(`upload inside ${browser} at 375px`, () => {
    test.use({
      viewport: { width: 375, height: 812 },
      userAgent,
      hasTouch: true,
      isMobile: true,
    });

    for (const path of ['/', '/upload']) {
      test(`says where to open ${path} before a file is chosen`, async ({
        page,
      }) => {
        const pageErrors: string[] = [];
        page.on('pageerror', (error) => pageErrors.push(error.message));
        page.on('console', (message) => {
          if (message.type() === 'error') pageErrors.push(message.text());
        });
        await mockBackend(page);
        await page.goto(path);

        const notice = page.getByText(NOTICE);
        await expect(notice).toBeVisible();
        await expect(notice).toContainText(`Open this page in ${opensIn}`);
        await expect(
          page.getByRole('textbox', { name: 'Link to this page' })
        ).toHaveValue(new RegExp(`${path}$`));
        await expect(page.locator('#pakker')).toBeAttached();
        expect(await sidewaysScroll(page)).toBeLessThanOrEqual(0);
        expect(pageErrors).toEqual([]);
      });
    }
  });
}

test.describe('upload in Safari at 375px', () => {
  test.use({
    viewport: { width: 375, height: 812 },
    userAgent: SAFARI_IPHONE,
    hasTouch: true,
    isMobile: true,
  });

  test('shows no in-app browser notice on /upload', async ({ page }) => {
    await mockBackend(page);
    await page.goto('/upload');

    await expect(page.locator('#upload-panel-local')).toBeVisible();
    await expect(page.getByText(NOTICE)).toHaveCount(0);
  });
});
