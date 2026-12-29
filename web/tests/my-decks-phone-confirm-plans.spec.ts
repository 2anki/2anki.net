import { test, expect, type Locator, type Page } from '@playwright/test';

interface Plan {
  name: string;
  patreon: boolean;
  subscriber: boolean;
  autoSyncActive?: boolean;
}

const PLANS: Plan[] = [
  { name: 'free', patreon: false, subscriber: false },
  { name: 'subscriber', patreon: false, subscriber: true },
  { name: 'lifetime', patreon: true, subscriber: false },
  {
    name: 'Auto Sync',
    patreon: false,
    subscriber: true,
    autoSyncActive: true,
  },
];

const LONG_DECK_NAME =
  'Synthetic deck with a very long title that never fits on a phone screen';

const JOBS = [
  {
    id: 3,
    object_id: 'obj-3',
    owner: '4242',
    status: 'done',
    title: LONG_DECK_NAME,
    type: 'page',
    created_at: '2026-01-03T10:00:00.000Z',
    download_key: 'synthetic-key-3.apkg',
    upload_id: 33,
    restartable: false,
    job_reason_failure: null,
    card_count: 42,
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

async function openMyDecks(page: Page, plan: Plan): Promise<void> {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await json(page, '**/api/**', []);
  await json(page, '**/api/users/debug/locals**', {
    locals: {
      owner: 4242,
      patreon: plan.patreon,
      subscriber: plan.subscriber,
    },
    user: { id: 4242, name: 'Synthetic User', email: 'synthetic@example.test' },
    features: {},
    linked_email: '',
    autoSyncActive: plan.autoSyncActive ?? false,
  });
  await json(page, '**/api/upload/jobs', JOBS);
  await json(page, '**/api/upload/mine', []);
  await json(page, '**/api/upload/dropbox/mine**', []);
  await page.goto('/downloads');
  await expect(page.locator('table tbody tr').first()).toBeVisible();
}

async function expectInsideWidth(locator: Locator, width: number) {
  const box = await locator.boundingBox();
  if (box == null) {
    throw new Error('element has no box');
  }
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(width);
}

for (const width of [320, 375, 414]) {
  test.describe(`My decks confirm at ${width}px`, () => {
    test.use({
      viewport: { width, height: 800 },
      isMobile: true,
      hasTouch: true,
    });

    for (const plan of PLANS) {
      test(`keeps Delete? and Cancel on screen for a ${plan.name} account`, async ({
        page,
      }) => {
        await openMyDecks(page, plan);
        await page
          .getByRole('button', { name: `Delete ${LONG_DECK_NAME}` })
          .click();

        const confirm = page.getByRole('button', { name: 'Delete?' });
        await expect(confirm).toBeFocused();
        await expectInsideWidth(confirm, width);
        await expectInsideWidth(
          page.getByRole('button', { name: 'Cancel' }),
          width
        );
        const overflow = await page.evaluate(() => {
          const scroller = document.querySelector('table')?.parentElement;
          return {
            document:
              document.documentElement.scrollWidth -
              document.documentElement.clientWidth,
            table:
              scroller == null
                ? 0
                : scroller.scrollWidth - scroller.clientWidth,
          };
        });
        expect(overflow).toEqual({ document: 0, table: 0 });
      });
    }
  });
}
