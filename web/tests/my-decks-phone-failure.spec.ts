import { test, expect, type Locator, type Page } from '@playwright/test';

const LOCALS = {
  locals: { owner: 4242, patreon: false, subscriber: false },
  user: { id: 4242, name: 'Synthetic User', email: 'synthetic@example.test' },
  features: {},
  linked_email: '',
  autoSyncActive: false,
};

const FAILURE_TEXT =
  'Something went wrong while reading this page because a very long block of plain text explanation kept going past the width of a small phone screen without any break';

const DONE_JOB = {
  id: 3,
  object_id: 'obj-3',
  owner: '4242',
  status: 'done',
  title: 'Synthetic deck that finished',
  type: 'page',
  created_at: '2026-01-03T10:00:00.000Z',
  download_key: 'synthetic-key-3.apkg',
  upload_id: 33,
  restartable: false,
  job_reason_failure: null,
  card_count: 42,
};

const FAILED_JOB = {
  id: 6,
  object_id: 'obj-6',
  owner: '4242',
  status: 'failed',
  title: 'Synthetic deck that failed',
  type: 'page',
  created_at: '2026-01-02T09:00:00.000Z',
  download_key: null,
  upload_id: null,
  restartable: false,
  job_reason_failure: FAILURE_TEXT,
  card_count: null,
};

const DRIVE_NAME = 'Synthetic Drive document';

const DRIVE_UPLOADS = [
  {
    id: 'drive-1',
    iconUrl: 'https://example.test/icon.png',
    mimeType: 'application/vnd.google-apps.document',
    name: DRIVE_NAME,
    sizeBytes: '4096',
    url: 'https://example.test/drive-1',
    last_converted_at: '2026-01-01T09:00:00.000Z',
  },
];

async function json(page: Page, pattern: string, body: unknown): Promise<void> {
  await page.route(pattern, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    })
  );
}

async function mockMyDecks(
  page: Page,
  options: { jobs: unknown[]; driveUploads?: unknown[] }
): Promise<void> {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await json(page, '**/api/**', []);
  await json(page, '**/api/users/debug/locals**', LOCALS);
  await json(page, '**/api/upload/jobs', options.jobs);
  await json(page, '**/api/upload/mine', []);
  await json(page, '**/api/upload/dropbox/mine**', []);
  await json(
    page,
    '**/api/upload/google_drive/mine**',
    options.driveUploads ?? []
  );
  await page.goto('/downloads');
}

async function documentOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  );
}

async function expectInsideWidth(locator: Locator, width: number) {
  const box = await locator.boundingBox();
  if (box == null) {
    throw new Error('element has no box');
  }
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
}

const PHONE = { isMobile: true, hasTouch: true };

for (const width of [320, 375, 414]) {
  test.describe(`My decks failure and Drive rows at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 }, ...PHONE });

    test('keeps an opened long failure reason cell inside the screen', async ({
      page,
    }) => {
      await mockMyDecks(page, { jobs: [DONE_JOB, FAILED_JOB] });
      await expect(page.locator('table tbody tr').first()).toBeVisible();

      await page.getByRole('button', { name: 'Show failure reason' }).click();
      const failureCell = page
        .locator('table tbody td[colspan="4"]')
        .filter({ hasText: FAILURE_TEXT });
      await expect(failureCell).toHaveCount(1);
      await expect(failureCell).toBeVisible();
      await expectInsideWidth(failureCell, width);
      expect(await documentOverflow(page)).toBe(0);
    });

    test('keeps the Google Drive row and its actions inside the screen', async ({
      page,
    }) => {
      await mockMyDecks(page, {
        jobs: [DONE_JOB],
        driveUploads: DRIVE_UPLOADS,
      });

      const driveCell = page.getByRole('cell', {
        name: DRIVE_NAME,
        exact: true,
      });
      await expect(driveCell).toBeVisible();
      await expectInsideWidth(driveCell, width);
      const driveRow = page.locator('table tbody tr').filter({
        hasText: DRIVE_NAME,
      });
      const actions = driveRow.locator('a, button');
      const count = await actions.count();
      expect(count).toBeGreaterThan(0);
      for (let index = 0; index < count; index += 1) {
        await expectInsideWidth(actions.nth(index), width);
      }
      expect(await documentOverflow(page)).toBe(0);
    });
  });
}
