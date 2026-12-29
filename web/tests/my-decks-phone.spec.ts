import { test, expect, type Locator, type Page } from '@playwright/test';

interface Plan {
  patreon: boolean;
  subscriber: boolean;
  autoSyncActive?: boolean;
}

function localsFor({ patreon, subscriber, autoSyncActive }: Plan) {
  return {
    locals: { owner: 4242, patreon, subscriber },
    user: { id: 4242, name: 'Synthetic User', email: 'synthetic@example.test' },
    features: {},
    linked_email: '',
    autoSyncActive: autoSyncActive ?? false,
  };
}

const PLANS = [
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

const DROPBOX_UPLOADS = [
  {
    id: 77,
    bytes: 2048,
    name: 'Synthetic Dropbox deck with a long filename.apkg',
    created_at: '2026-01-01T09:00:00.000Z',
  },
];

const MONTHLY_LIMIT_JOB = {
  id: 5,
  object_id: 'obj-5',
  owner: '4242',
  status: 'failed',
  title: 'Synthetic deck over the monthly limit',
  type: 'page',
  created_at: '2026-01-04T10:00:00.000Z',
  download_key: null,
  upload_id: null,
  restartable: false,
  job_reason_failure: JSON.stringify({
    code: 'monthly_limit',
    cards_used: 100,
    limit: 100,
    reset_on: '2026-02-01',
  }),
  card_count: null,
};

const FAILED_JOB = {
  id: 6,
  object_id: 'obj-6',
  owner: '4242',
  status: 'failed',
  title: 'Synthetic deck that failed',
  type: 'page',
  created_at: '2026-01-04T09:00:00.000Z',
  download_key: null,
  upload_id: null,
  restartable: false,
  job_reason_failure:
    'Something went wrong while reading this page with a long explanation that wraps',
  card_count: null,
};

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
  {
    id: 1,
    object_id: 'obj-1',
    owner: '4242',
    status: 'step3_building_deck',
    title: 'Synthetic deck still building',
    type: 'page',
    created_at: '2026-01-02T10:00:00.000Z',
    download_key: null,
    upload_id: null,
    restartable: false,
    job_reason_failure: null,
    card_count: null,
  },
];

const UPLOADS = [
  {
    id: '10',
    size_mb: 1.2,
    owner: 4242,
    key: 'synthetic-upload-10.apkg',
    filename: 'Synthetic uploaded deck with a long filename.apkg',
    object_id: 'up-10',
    created_at: '2026-01-01T10:00:00.000Z',
    source: 'upload',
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
  options: {
    plan?: Plan;
    jobs?: unknown[];
    uploads?: unknown[];
    dropboxUploads?: unknown[];
  } = {}
): Promise<void> {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await json(page, '**/api/**', []);
  await json(
    page,
    '**/api/users/debug/locals**',
    localsFor(options.plan ?? PLANS[0])
  );
  await json(page, '**/api/upload/jobs', options.jobs ?? JOBS);
  await json(page, '**/api/upload/mine', options.uploads ?? UPLOADS);
  await json(
    page,
    '**/api/upload/dropbox/mine**',
    options.dropboxUploads ?? DROPBOX_UPLOADS
  );
  await page.goto('/downloads');
}

async function openMyDecks(page: Page, plan?: Plan): Promise<void> {
  await mockMyDecks(page, { plan });
  await expect(page.locator('table tbody tr').first()).toBeVisible();
}

async function scrollOffsets(page: Page) {
  return page.evaluate(() => {
    const scroller = document.querySelector('table')?.parentElement;
    return {
      document:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
      table: scroller == null ? 0 : scroller.scrollWidth - scroller.clientWidth,
    };
  });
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
  test.describe(`My decks at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 }, ...PHONE });

    test('shows the first row Download button without scrolling sideways', async ({
      page,
    }) => {
      await openMyDecks(page);

      const download = page
        .locator('table tbody tr')
        .first()
        .getByRole('link', { name: 'Download', exact: true });
      await expectInsideWidth(download, width);
    });

    for (const plan of PLANS) {
      test(`keeps every row action on screen for a ${plan.name} account`, async ({
        page,
      }) => {
        await openMyDecks(page, plan);
        await expect(
          page.getByRole('cell', { name: /^Synthetic Dropbox deck/ })
        ).toBeVisible();
        if (plan.patreon || plan.autoSyncActive === true) {
          await expect(
            page.getByRole('button', { name: /Send to Anki/ }).first()
          ).toBeVisible();
        }

        const actions = page.locator('table tbody tr').locator('a, button');
        const count = await actions.count();
        expect(count).toBeGreaterThan(0);
        for (let index = 0; index < count; index += 1) {
          await expectInsideWidth(actions.nth(index), width);
        }
        expect(await scrollOffsets(page)).toEqual({ document: 0, table: 0 });
      });
    }

    test('keeps the monthly-limit row and panel on screen', async ({
      page,
    }) => {
      await mockMyDecks(page, { jobs: [MONTHLY_LIMIT_JOB, ...JOBS] });

      const toggle = page.getByRole('button', {
        name: 'Collapse monthly limit details',
      });
      await expect(toggle).toBeVisible();
      await expectInsideWidth(toggle, width);

      const panel = page.locator('table tbody tr td[colspan="4"]');
      await expect(panel.first()).toBeVisible();
      const panelActions = panel.locator('a, button');
      const count = await panelActions.count();
      expect(count).toBeGreaterThan(0);
      for (let index = 0; index < count; index += 1) {
        await expectInsideWidth(panelActions.nth(index), width);
      }
      expect(await scrollOffsets(page)).toEqual({ document: 0, table: 0 });
    });

    test('keeps the notice and failure rows inside the screen', async ({
      page,
    }) => {
      const [doneJob, ...rest] = JOBS;
      await mockMyDecks(page, {
        jobs: [FAILED_JOB, { ...doneJob, empty_back_count: 1 }, ...rest],
      });

      const notice = page.getByText(/1 toggle had no answer inside/);
      await expect(notice).toBeVisible();
      await expectInsideWidth(notice, width);

      await page
        .getByRole('button', { name: 'Show failure reason' })
        .first()
        .click();
      const failure = page.getByText(FAILED_JOB.job_reason_failure, {
        exact: false,
      });
      await expect(failure.first()).toBeVisible();
      await expectInsideWidth(
        page.locator('table tbody td[colspan="4"]').last(),
        width
      );
      expect(await scrollOffsets(page)).toEqual({ document: 0, table: 0 });
    });

    test('keeps Delete? and Cancel on screen once a deck asks to delete', async ({
      page,
    }) => {
      await openMyDecks(page);
      await page
        .locator('table tbody tr')
        .first()
        .getByRole('button', { name: 'Delete', exact: true })
        .click();

      const confirm = page.getByRole('button', { name: 'Delete?' });
      await expect(confirm).toBeFocused();
      await expectInsideWidth(confirm, width);
      await expectInsideWidth(
        page.getByRole('button', { name: 'Cancel' }),
        width
      );
      expect(await scrollOffsets(page)).toEqual({ document: 0, table: 0 });
    });

    test('fits the no-match row when a filter hides every deck', async ({
      page,
    }) => {
      await openMyDecks(page);
      await page.getByRole('button', { name: 'Failed', exact: true }).click();

      const noMatch = page.getByText('No decks match this filter.');
      await expect(noMatch).toBeVisible();
      await expectInsideWidth(noMatch, width);
      expect(await scrollOffsets(page)).toEqual({ document: 0, table: 0 });
    });

    test('shows the empty state without a table for an account with no decks', async ({
      page,
    }) => {
      await mockMyDecks(page, { jobs: [], uploads: [], dropboxUploads: [] });

      await expect(
        page.getByRole('heading', { name: 'My decks', level: 1 })
      ).toBeVisible();
      await expect(page.locator('table')).toHaveCount(0);
      expect(await scrollOffsets(page)).toEqual({ document: 0, table: 0 });
    });
  });
}

test.describe('My decks on desktop at 1280px', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('keeps the four-column table with its header row', async ({ page }) => {
    await openMyDecks(page);

    const headers = page.locator('table thead th');
    await expect(headers).toHaveText(['Name', 'Source', 'Created', 'Actions']);
    const tops = await headers.evaluateAll((cells) =>
      cells.map((cell) => Math.round(cell.getBoundingClientRect().top))
    );
    expect(new Set(tops).size).toBe(1);
    const displays = await page
      .locator('table tbody tr')
      .first()
      .evaluate((row) => [
        getComputedStyle(row).display,
        ...Array.from(row.children).map(
          (cell) => getComputedStyle(cell).display
        ),
      ]);
    expect(displays).toEqual([
      'table-row',
      'table-cell',
      'table-cell',
      'table-cell',
      'table-cell',
    ]);
  });
});
