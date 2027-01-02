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
    activeClient?: boolean;
    jobs?: unknown[];
    uploads?: unknown[];
    dropboxUploads?: unknown[];
  } = {}
): Promise<void> {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await json(page, '**/api/**', []);
  if (options.activeClient) {
    await json(page, '**/api/ankify/clients', [{ status: 'active' }]);
  }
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
          const send = page
            .getByRole('button', { name: /Send to Anki/ })
            .first();
          await expect(send).toBeVisible();
          await expect(send).toBeDisabled();
          await expect(send).toHaveAttribute(
            'title',
            'Set up your Anki on the Ankify page first'
          );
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

      const panel = page.locator('table tbody tr td[colspan="5"]');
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
        page.locator('table tbody td[colspan="5"]').last(),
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

    test('keeps the selection bar and download dialog on screen', async ({
      page,
    }) => {
      const errors = collectConsoleErrors(page);
      await openMyDecks(page);
      await page.getByRole('button', { name: 'Accept all' }).click();

      await expect(
        page.getByRole('checkbox', { name: 'Select all ready decks' })
      ).toBeHidden();
      for (const box of await page
        .getByRole('checkbox', { name: 'Select', exact: true })
        .all()) {
        await expectInsideWidth(box, width);
        await box.check();
      }
      const bar = page.getByRole('region', { name: 'Selected decks' });
      await expect(bar).toContainText('2 decks selected');
      await expectInsideWidth(bar, width);
      for (const button of await bar.getByRole('button').all()) {
        await expectInsideWidth(button, width);
      }
      expect(await scrollOffsets(page)).toEqual({ document: 0, table: 0 });
      const barBox = await bar.getByRole('status').boundingBox();
      expect(barBox).not.toBeNull();
      expect((barBox?.y ?? 0) + (barBox?.height ?? 0)).toBeLessThanOrEqual(800);

      await bar.getByRole('button', { name: 'Download', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Download 2 decks' });
      await expect(dialog).toBeVisible();
      for (const control of await dialog
        .locator('button, input[type="radio"] + *')
        .all()) {
        await expectInsideWidth(control, width);
      }
      expect(errors).toEqual([]);
    });
  });
}

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

test.describe('My decks on desktop at 1280px', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('keeps the four-column table when only one deck can be selected', async ({
    page,
  }) => {
    await mockMyDecks(page, { uploads: [] });
    await expect(page.locator('table tbody tr').first()).toBeVisible();

    await expect(page.locator('table thead th')).toHaveText([
      'Name',
      'Source',
      'Created',
      'Actions',
    ]);
    await expect(page.getByRole('checkbox')).toHaveCount(0);
  });

  test('keeps deck actions aligned with and without skipped cards', async ({
    page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('2anki-theme', 'dark'));
    const [done] = JOBS;
    await mockMyDecks(page, {
      plan: { patreon: true, subscriber: false },
      activeClient: true,
      jobs: [
        { ...done, title: 'Biology' },
        {
          ...done,
          id: 4,
          object_id: 'obj-4',
          title: 'Untitled',
          download_key: 'synthetic-key-4.apkg',
          upload_id: 34,
          empty_back_count: 1,
        },
      ],
      dropboxUploads: [],
    });
    await page.getByRole('button', { name: 'Accept all' }).click();
    const table = page.getByRole('table');
    const checkbox = table
      .getByRole('checkbox', { name: 'Select', exact: true })
      .first();
    await expect(checkbox).toHaveCSS('color-scheme', 'dark');
    const name = page.getByText('Untitled', { exact: true });
    const cell = table.getByRole('cell').filter({ has: name });
    const report = cell.getByRole('button', {
      name: 'Conversion report 1 skipped',
    });
    await expect(report).toBeVisible();
    const send = table.getByRole('button', { name: 'Send to Anki' });
    await expect(send).toHaveCount(3);

    for (const width of [1280, 1024, 375]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await scrollOffsets(page)).toEqual({ document: 0, table: 0 });
      const titleBox = await name.boundingBox();
      const reportBox = await report.boundingBox();
      if (!titleBox || !reportBox)
        throw new Error('Missing deck name or report');
      expect(reportBox.y).toBeGreaterThanOrEqual(
        titleBox.y + titleBox.height - 1
      );
      const heights = await table
        .getByRole('row')
        .filter({ hasText: 'Conversion report' })
        .evaluateAll((rows) =>
          rows.map((row) => row.getBoundingClientRect().height)
        );
      expect(heights).toHaveLength(2);
      expect(Math.abs(heights[0] - heights[1])).toBeLessThanOrEqual(1);

      let rowCenters: number[] | undefined;
      for (const control of [
        table.getByRole('link', { name: 'Download', exact: true }),
        table.getByRole('link', { name: 'Preview', exact: true }),
        send,
        table.getByRole('button', { name: 'Delete', exact: true }),
      ]) {
        const positions = await control.evaluateAll((buttons) =>
          buttons.map((button) => {
            const { x, y, height } = button.getBoundingClientRect();
            return { x: Math.round(x), center: Math.round(y + height / 2) };
          })
        );
        expect(positions).toHaveLength(3);
        expect(new Set(positions.map((p) => p.x)).size).toBe(1);
        const centers = positions.map((p) => p.center);
        rowCenters ??= centers;
        expect(centers).toEqual(rowCenters);
      }
      for (const button of await send.all()) {
        const lines = await button.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getClientRects().length;
        });
        expect(lines).toBe(1);
      }
    }

    await json(page, '**/api/ankify/dispatch', {
      created: 1890,
      updated: 452,
      anki_web_sync: 'synced',
      errors: [],
      deck_names: [],
    });
    await send.first().click();
    await expect(
      table.getByRole('button', { name: /synced to AnkiWeb/ })
    ).toBeVisible();
    for (const width of [375, 1024]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await scrollOffsets(page)).toEqual({ document: 0, table: 0 });
    }
  });

  test('downloads two selected decks as one combined deck', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    let requestBody: unknown = null;
    await mockMyDecks(page);
    await page.route('**/api/download/selection', (route) => {
      requestBody = route.request().postDataJSON();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          token: '00000000-0000-4000-8000-000000000000',
          filename: '2anki.apkg',
          included: [
            { key: 'synthetic-key-3.apkg', name: LONG_DECK_NAME },
            { key: 'synthetic-upload-10.apkg', name: 'Synthetic upload' },
          ],
          missing: [],
          bytes: 4096,
        }),
      });
    });
    await page.route('**/api/download/selection/*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/octet-stream',
        headers: { 'Content-Disposition': 'attachment; filename="2anki.apkg"' },
        body: 'apkg',
      })
    );

    await page
      .getByRole('checkbox', { name: 'Select all ready decks' })
      .check();
    await page
      .getByRole('region', { name: 'Selected decks' })
      .getByRole('button', { name: 'Download', exact: true })
      .click();
    await page.getByRole('radio', { name: /One combined deck/ }).check();
    const download = page.waitForEvent('download');
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Download', exact: true })
      .click();

    expect((await download).url()).toMatch(
      /\/api\/download\/selection\/00000000-0000-4000-8000-000000000000$/
    );
    expect(requestBody).toEqual({
      keys: ['synthetic-key-3.apkg', 'synthetic-upload-10.apkg'],
      format: 'merged',
    });
    await expect(
      page.getByText('Downloading 2 decks combined into one.')
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

  for (const control of ['Cancel', 'Close']) {
    test(`puts focus back on the bar Download button when ${control} closes the dialog`, async ({
      page,
    }) => {
      await openMyDecks(page);
      await page
        .getByRole('checkbox', { name: 'Select all ready decks' })
        .check();
      const barDownload = page
        .getByRole('region', { name: 'Selected decks' })
        .getByRole('button', { name: 'Download', exact: true });
      await barDownload.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();

      await dialog.getByRole('button', { name: control, exact: true }).focus();
      await page.keyboard.press('Enter');

      await expect(dialog).toBeHidden();
      await expect(barDownload).toBeFocused();
    });
  }

  test('keeps the table with its header row and a select column', async ({
    page,
  }) => {
    await openMyDecks(page);

    const headers = page.locator('table thead th');
    await expect(headers).toHaveText([
      '',
      'Name',
      'Source',
      'Created',
      'Actions',
    ]);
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
      'table-cell',
    ]);
  });
});

test.describe('My decks selection bar on a short phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, ...PHONE });

  test('leaves the end of the page reachable above a tall download notice', async ({
    page,
  }) => {
    await openMyDecks(page);
    await page.getByRole('button', { name: 'Accept all' }).click();
    await page.route('**/api/download/selection', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          token: '00000000-0000-4000-8000-000000000000',
          filename: '2anki.zip',
          included: [{ key: 'synthetic-key-3.apkg', name: LONG_DECK_NAME }],
          missing: Array.from({ length: 8 }, (_, index) => ({
            key: `synthetic-gone-${index}.apkg`,
            name: `Synthetic deck no longer stored ${index}`,
            reason: 'missing',
          })),
          bytes: 4096,
        }),
      })
    );
    await page.route('**/api/download/selection/*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/octet-stream',
        headers: { 'Content-Disposition': 'attachment; filename="2anki.zip"' },
        body: 'zip',
      })
    );
    for (const box of await page
      .getByRole('checkbox', { name: 'Select', exact: true })
      .all()) {
      await box.check();
    }
    const bar = page.getByRole('region', { name: 'Selected decks' });
    await bar.getByRole('button', { name: 'Download', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Download', exact: true })
      .click();
    const panel = bar.getByRole('status');
    await expect(panel).toContainText('Synthetic deck no longer stored 7');

    await page.evaluate(() =>
      globalThis.scrollTo(0, document.documentElement.scrollHeight)
    );
    const updated = page.getByText(/^Updated /);
    const updatedBox = await updated.boundingBox();
    const panelBox = await panel.boundingBox();
    expect(panelBox?.height ?? 0).toBeGreaterThan(160);
    expect(
      (updatedBox?.y ?? 0) + (updatedBox?.height ?? 0)
    ).toBeLessThanOrEqual(panelBox?.y ?? 0);
  });
});
