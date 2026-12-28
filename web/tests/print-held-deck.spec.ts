import { test, expect, type Page } from '@playwright/test';

test.use({ viewport: { width: 375, height: 812 } });

const ONE_PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

async function mockBackend(page: Page, session: { signedIn: boolean }) {
  await page.route('**/api/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({}),
    })
  );
  await page.route('**/api/users/debug/locals**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        session.signedIn
          ? {
              user: { id: 7 },
              locals: { owner: 7, patreon: false, subscriber: false },
              linked_email: '',
              freePrintAvailable: true,
            }
          : { user: {}, locals: {}, linked_email: '', freePrintAvailable: null }
      ),
    })
  );
}

test('a deck picked signed out on Print previews after logging in, without picking it again', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const session = { signedIn: false };
  await mockBackend(page, session);
  const previewedNames: string[] = [];
  await page.route('**/api/apkg/pdf/preview', async (route) => {
    const body = route.request().postDataBuffer()?.toString('latin1') ?? '';
    previewedNames.push(/filename="([^"]+)"/.exec(body)?.[1] ?? '');
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        image: ONE_PIXEL_PNG,
        totalCards: 42,
        previewedCards: 3,
      }),
    });
  });

  await page.goto('/print');
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: 'Biology.apkg',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('PK'),
    });

  const prompt = page.getByRole('region', {
    name: 'Log in to preview and print this deck',
  });
  await expect(
    prompt.getByText('This deck stays on this device for 1 hour', {
      exact: false,
    })
  ).toBeVisible();
  await prompt.getByRole('link', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/login\?redirect=\/print/);
  expect(previewedNames).toEqual([]);

  session.signedIn = true;
  await page.goto('/print');

  await expect(page.getByText(/first 3 of 42 cards/i)).toBeVisible();
  expect(previewedNames).toEqual(['Biology.apkg']);

  await page.reload();
  await expect(
    page.getByText('Drop an Anki deck (.apkg) here', { exact: true })
  ).toBeVisible();
  expect(previewedNames).toEqual(['Biology.apkg']);
  expect(
    errors.filter((text) => !/status of (400|401|404)/.test(text))
  ).toEqual([]);
});
