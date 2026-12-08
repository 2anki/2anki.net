import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, expect, type Page } from '@playwright/test';

test.use({ viewport: { width: 375, height: 812 } });

const MB = 1024 * 1024;

function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(err.message));
  return errors;
}

const IGNORED = ['hotjar', 'youtube', 'favicon', 'failed to load resource'];
function realErrors(errors: string[]): string[] {
  return errors.filter(
    (e) => !IGNORED.some((n) => e.toLowerCase().includes(n))
  );
}

async function mockBackend(page: Page): Promise<void> {
  await page.route('**/api/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true }),
    })
  );
  await page.route('**/api/upload/mine**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
  );
  await page.route('**/api/upload/jobs**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
  );
  await page.route('**/api/users/debug/locals**', (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ message: 'Not authenticated' }),
    })
  );
}

async function openUploadPage(page: Page): Promise<void> {
  await page.goto('/upload');
  await expect(page.locator('#upload-panel-local')).toBeVisible();
  // The cookie banner covers the lower half of the drop zone at this width,
  // and these tests click what is under it.
  await page.getByRole('button', { name: 'Only necessary' }).click();
}

// Takes the upload over a real socket, so the browser has real bytes to
// report, and answers with a deck once the whole body has arrived.
async function startUploadReceiver(): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'X-Card-Count': '9',
      });
      res.end('fake-apkg');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/api/upload/file`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

async function slowTheUpload(page: Page, bytesPerSecond: number) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 20,
    downloadThroughput: -1,
    uploadThroughput: bytesPerSecond,
  });
}

function countFileChoosers(page: Page): () => number {
  let opened = 0;
  page.on('filechooser', () => {
    opened += 1;
  });
  return () => opened;
}

test('a slow upload shows what has been sent and can be cancelled with a click at 375px', async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  const receiver = await startUploadReceiver();
  try {
    await mockBackend(page);
    await page.route('**/api/upload/file', (route) =>
      route.continue({ url: receiver.url })
    );
    await openUploadPage(page);
    await slowTheUpload(page, 200 * 1024);
    const fileChoosers = countFileChoosers(page);

    await page.setInputFiles('#pakker', {
      name: 'lecture.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.alloc(8 * MB, 1),
    });

    const bar = page.getByRole('progressbar', { name: 'Upload progress' });
    await expect(bar).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('upload-progress')).toContainText(
      /of 8\.0 MB/
    );
    await expect(
      page.getByText('Keep this tab open until your deck is ready.')
    ).toBeVisible();
    const scrollWidth = await page.evaluate(
      () => document.documentElement.scrollWidth
    );
    expect(scrollWidth).toBeLessThanOrEqual(376);

    await page
      .getByRole('button', { name: 'Cancel upload', exact: true })
      .click();

    await expect(page.getByText('Drop your files here')).toBeVisible();
    await expect(bar).toHaveCount(0);
    await expect(page.locator('#pakker')).toBeFocused();
    expect(fileChoosers()).toBe(0);
    expect(realErrors(errors)).toEqual([]);
  } finally {
    await receiver.close();
  }
});

test('a slow upload that gets through says uploaded, then hands over the deck at 375px', async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  const receiver = await startUploadReceiver();
  try {
    await mockBackend(page);
    await page.route('**/api/upload/file', (route) =>
      route.continue({ url: receiver.url })
    );
    await openUploadPage(page);
    await slowTheUpload(page, 1 * MB);

    await page.setInputFiles('#pakker', {
      name: 'lecture.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.alloc(6 * MB, 1),
    });

    await expect(
      page.getByRole('progressbar', { name: 'Upload progress' })
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('9 cards')).toBeVisible({ timeout: 30_000 });
    expect(realErrors(errors)).toEqual([]);
  } finally {
    await receiver.close();
  }
});

test('an upload the server redirects to the limit page lands there at 375px', async ({
  page,
}) => {
  await mockBackend(page);
  await page.route('**/api/upload/file', (route) =>
    route.fulfill({
      status: 302,
      headers: { Location: '/limit?kind=anonymous' },
      body: '',
    })
  );
  await openUploadPage(page);

  await page.setInputFiles('#pakker', {
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('some notes'),
  });

  await page.waitForURL(/\/limit/, { timeout: 15_000 });
  expect(new URL(page.url()).pathname).toBe('/limit');
});

test('Stop waiting takes a real click while the page waits for a dropped deck at 375px', async ({
  page,
}) => {
  await mockBackend(page);
  await page.route('**/api/upload/file', (route) => route.abort('failed'));
  await page.route('**/api/download/recover/**', (route) =>
    route.fulfill({ status: 404, body: '' })
  );
  await openUploadPage(page);
  const fileChoosers = countFileChoosers(page);

  await page.setInputFiles('#pakker', {
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('some notes'),
  });
  await expect(
    page.getByText(
      "Your connection dropped, but we're still building your deck."
    )
  ).toBeVisible({ timeout: 10_000 });

  await page.getByRole('button', { name: 'Stop waiting', exact: true }).click();

  await expect(
    page.getByRole('button', { name: 'Try again', exact: true })
  ).toBeVisible({ timeout: 10_000 });
  expect(fileChoosers()).toBe(0);
});

test('an upload redirected to the card limit shows the limit screen in place at 375px', async ({
  page,
}) => {
  const errors = collectConsoleErrors(page);
  await mockBackend(page);
  await page.route('**/api/upload/file', (route) =>
    route.fulfill({
      status: 302,
      headers: { Location: '/limit?kind=card_count' },
      body: '',
    })
  );
  await openUploadPage(page);

  await page.setInputFiles('#pakker', {
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('some notes'),
  });

  await expect(page.getByRole('button', { name: /Get Day Pass/ })).toBeVisible({
    timeout: 15_000,
  });
  expect(new URL(page.url()).pathname).toBe('/upload');
  expect(realErrors(errors)).toEqual([]);
});
