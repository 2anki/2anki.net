import { test, expect, type Page } from '@playwright/test';

const INSTAGRAM_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 360.0.0.0';
const SAFARI_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const NOTICE = /Google sign-in doesn't work in this app's built-in browser/;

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
  await page.route('**/api/users/debug/locals**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ locals: {}, user: null, features: {} }),
    })
  );
}

test.describe('sign-in inside an Instagram in-app browser at 375px', () => {
  test.use({
    viewport: { width: 375, height: 812 },
    userAgent: INSTAGRAM_IPHONE,
    hasTouch: true,
    isMobile: true,
  });

  for (const path of ['/login', '/register']) {
    test(`explains Google sign-in on ${path} without sideways scroll`, async ({
      page,
    }) => {
      const consoleErrors: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
      });
      await mockBackend(page);
      await page.goto(path);

      const notice = page.getByText(NOTICE);
      await expect(notice).toBeVisible();
      await expect(notice).toContainText('Open this page in Safari');
      await expect(
        page.getByRole('button', { name: 'Copy link' })
      ).toBeVisible();
      await expect(
        page.getByRole('textbox', { name: 'Link to this page' })
      ).toHaveValue(new RegExp(`${path}$`));
      await expect(
        page.locator('a[href^="/api/users/auth/google/init"]')
      ).toBeVisible();

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth
      );
      expect(overflow).toBeLessThanOrEqual(0);
      expect(consoleErrors).toEqual([]);
    });
  }
});

test.describe('sign-in in Safari at 375px', () => {
  test.use({
    viewport: { width: 375, height: 812 },
    userAgent: SAFARI_IPHONE,
    hasTouch: true,
    isMobile: true,
  });

  test('shows no in-app browser notice', async ({ page }) => {
    await mockBackend(page);
    await page.goto('/login');

    await expect(
      page.getByRole('heading', { name: 'Log in to 2anki' })
    ).toBeVisible();
    await expect(page.getByText(NOTICE)).toHaveCount(0);
  });
});
