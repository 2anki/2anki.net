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
