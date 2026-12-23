import { test, expect, type Page } from '@playwright/test';

const TABS = [
  'Basic',
  'Basic and reversed',
  'Cloze',
  'Overlapping cloze',
  'Type the answer',
  'Multiple choice',
  'Image occlusion',
] as const;

const VIEWPORTS = [
  { width: 375, height: 812 },
  { width: 1440, height: 900 },
] as const;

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

async function measure(page: Page) {
  const demo = page.getByRole('region', {
    name: 'How your notes become cards',
  });
  const box = await demo.boundingBox();
  if (box == null) throw new Error('demo is not rendered');
  return Math.round(box.height);
}

for (const viewport of VIEWPORTS) {
  test(`switching note types keeps the demo height at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await mockBackend(page);
    await page.goto('/');

    const tabs = page.getByRole('tablist', { name: 'Note types' });
    await expect(tabs).toBeVisible();
    const basicHeight = await measure(page);

    for (const name of TABS) {
      await tabs.getByRole('tab', { name, exact: true }).click();
      await expect(page.getByRole('tabpanel', { name })).toBeVisible();
      expect(await measure(page), name).toBe(basicHeight);
    }
  });
}
