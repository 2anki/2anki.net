import { test, expect, type Page } from '@playwright/test';

test.use({ viewport: { width: 1280, height: 800 } });

async function mockFreeUser(page: Page): Promise<void> {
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
      body: JSON.stringify({
        locals: { owner: 1, patreon: false, subscriber: false },
        user: { id: 1, name: 'Test User', email: 'test@example.com' },
        features: {},
      }),
    })
  );
  await page.route('**/api/users/usage**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        cards_used: 23,
        cards_limit: 100,
        unlimited: false,
      }),
    })
  );
}

test('the collapsed sidebar rail hides the plan card', async ({ page }) => {
  await page.addInitScript(() => localStorage.clear());
  await mockFreeUser(page);
  await page.goto('/upload');

  const card = page.getByRole('region', { name: 'Your plan' });
  await expect(card).toBeVisible();

  await page.getByRole('button', { name: 'Collapse sidebar' }).click();

  await expect(card).toBeHidden();
});

test('the mobile drawer keeps focus inside and restores desktop navigation on resize', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockFreeUser(page);
  await page.goto('/upload');
  const drawer = page.getByTestId('app-sidebar');
  const open = page.getByRole('button', { name: 'Open navigation' });
  await expect(drawer).toBeHidden();
  await open.click();
  const close = drawer.getByRole('button', { name: 'Close navigation' });
  await expect(close).toBeVisible();
  await expect(
    drawer.getByRole('link', { name: 'Make flashcards' })
  ).toHaveAttribute('aria-current', 'page');
  await info.attach('Mobile navigation', {
    body: await drawer.screenshot(),
    contentType: 'image/png',
  });
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await open.click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(close).toBeHidden();
  await expect(page.getByRole('main')).toBeVisible();
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(drawer.getByRole('link', { name: 'Note types' })).toBeVisible();
});
