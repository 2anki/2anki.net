import { test, expect, type Page } from '@playwright/test';

test.use({
  viewport: { width: 375, height: 812 },
  hasTouch: true,
  isMobile: true,
});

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
      body: JSON.stringify({ user: null, locals: {}, features: {} }),
    })
  );
}

test('hides the drag-and-drop prompt on a touch screen at /', async ({
  page,
}) => {
  await mockSignedOutBackend(page);
  await page.goto('/');

  await expect(
    page.getByRole('button', { name: /choose/i }).first()
  ).toBeVisible();
  await expect(page.getByText('Drop your files here')).toBeHidden();
});
