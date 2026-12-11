#!/usr/bin/env node
// verify-2anki drive recipes. Each recipe runs once at 375px and once at 1280px,
// each width in a fresh signed-out browser context, and writes its evidence to
// <run>/evidence/<recipe>-<width>/ where <run> is the run verify.sh launched.
//
//   node drive.mjs smoke <route>                     open a route, capture it
//   node drive.mjs upload [file] [--route /upload] [--expect-notes N]
//                                                    upload a file, keep the deck
//
// Exit code 0 only when every check of every width passed.

import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '../../../..');
const requireFromWeb = createRequire(path.join(repoRoot, 'web/package.json'));
const { chromium } = requireFromWeb('playwright');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const BASE_URL = localBaseUrl(process.env.VERIFY_BASE_URL ?? 'http://localhost:3000');
const WIDTHS = [
  { name: '375', viewport: { width: 375, height: 812 } },
  { name: '1280', viewport: { width: 1280, height: 800 } },
];
const DEFAULT_UPLOAD = path.join(scriptDir, '../fixtures/capitals.md');
const DEFAULT_UPLOAD_NOTES = 3;
const ERROR_BODY_LIMIT = 500;
const UPLOAD_TIMEOUT_MS = 120_000;

function localBaseUrl(candidate) {
  const url = new URL(candidate);
  if (url.protocol !== 'http:' || !LOCAL_HOSTS.has(url.hostname)) {
    throw new Error(`VERIFY_BASE_URL must be http on localhost or 127.0.0.1, got ${candidate}`);
  }
  return url.origin;
}

function assertAppRoute(route, usage) {
  if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//')) {
    throw new Error(usage);
  }
}

function currentRunDir() {
  const home =
    process.env.VERIFY_2ANKI_HOME ??
    path.join(os.homedir(), '.cache/verify-2anki');
  const link = path.join(home, 'current');
  if (!fs.existsSync(link)) {
    throw new Error('no current run; start one with verify.sh launch');
  }
  return fs.realpathSync(link);
}

function attachRecorders(page) {
  const consoleLines = [];
  const network = [];
  const pendingBodies = [];
  page.on('console', (message) =>
    consoleLines.push({ type: message.type(), text: message.text() })
  );
  page.on('pageerror', (error) =>
    consoleLines.push({ type: 'pageerror', text: error.message })
  );
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith('/api/')) return;
    const headers = response.headers();
    const entry = {
      method: response.request().method(),
      path: `${url.pathname}${url.search}`,
      status: response.status(),
      contentType: headers['content-type'] ?? null,
      contentDisposition: headers['content-disposition'] ?? null,
      cardCount: headers['x-card-count'] ?? null,
    };
    network.push(entry);
    if (response.status() >= 400) {
      pendingBodies.push(
        response
          .text()
          .then((body) => {
            entry.errorBody = body.slice(0, ERROR_BODY_LIMIT);
          })
          .catch(() => undefined)
      );
    }
  });
  return { consoleLines, network, pendingBodies };
}

function consoleErrors(consoleLines) {
  return consoleLines.filter(
    (line) =>
      (line.type === 'error' || line.type === 'pageerror') &&
      !/failed to load resource|favicon|hotjar|youtube/i.test(line.text)
  );
}

async function withWidth(recipe, width, body) {
  const outDir = path.join(currentRunDir(), 'evidence', `${recipe}-${width.name}`);
  fs.mkdirSync(outDir, { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: width.viewport,
    acceptDownloads: true,
    baseURL: BASE_URL,
  });
  const page = await context.newPage();
  const recorders = attachRecorders(page);
  const checks = [];
  const check = (name, passed, detail = null) =>
    checks.push({ name, passed: Boolean(passed), detail });
  try {
    await body({ page, context, outDir, check });
  } catch (error) {
    check('recipe ran to the end', false, String(error));
    await page
      .screenshot({ path: path.join(outDir, 'failure.png'), fullPage: true })
      .catch(() => undefined);
  } finally {
    await Promise.all(recorders.pendingBodies);
    const errors = consoleErrors(recorders.consoleLines);
    check('no console errors', errors.length === 0, errors);
    fs.writeFileSync(
      path.join(outDir, 'console.json'),
      JSON.stringify(recorders.consoleLines, null, 2)
    );
    fs.writeFileSync(
      path.join(outDir, 'network.json'),
      JSON.stringify(recorders.network, null, 2)
    );
    fs.writeFileSync(
      path.join(outDir, 'result.json'),
      JSON.stringify({ recipe, width: width.name, url: page.url(), checks }, null, 2)
    );
    await browser.close();
  }
  const failed = checks.filter((entry) => !entry.passed);
  for (const entry of checks) {
    process.stdout.write(
      `  ${entry.passed ? 'ok  ' : 'FAIL'}  ${recipe}@${width.name}  ${entry.name}\n`
    );
  }
  process.stdout.write(`  evidence: ${outDir}\n`);
  return failed.length === 0;
}

async function smoke(route) {
  assertAppRoute(route, 'usage: drive.mjs smoke <route>, where route starts with a single /');
  const results = [];
  for (const width of WIDTHS) {
    results.push(
      await withWidth(`smoke${route.replaceAll('/', '_')}`, width, async ({ page, outDir, check }) => {
        const response = await page.goto(route, { waitUntil: 'networkidle' });
        check('document answered 200', response?.status() === 200, response?.status());
        await page.locator('#root').waitFor();
        check('a heading rendered', (await page.locator('h1, h2').count()) > 0);
        await page.screenshot({ path: path.join(outDir, 'page.png'), fullPage: true });
      })
    );
  }
  return results.every(Boolean);
}

async function dismissCookieBanner(page) {
  const onlyNecessary = page.getByRole('button', { name: 'Only necessary', exact: true });
  if (await onlyNecessary.isVisible().catch(() => false)) {
    await onlyNecessary.click();
  }
}

function inspectDeck(deckPath) {
  const output = execFileSync(
    'python3',
    ['-I', path.join(scriptDir, 'inspect-apkg.py'), deckPath],
    { encoding: 'utf8' }
  );
  return JSON.parse(output);
}

async function upload(file, route, expectedNotes) {
  assertAppRoute(route, 'usage: --route must start with a single /');
  const source = path.resolve(file ?? DEFAULT_UPLOAD);
  if (!fs.existsSync(source)) throw new Error(`no such file: ${source}`);
  const results = [];
  for (const width of WIDTHS) {
    results.push(
      await withWidth('upload', width, async ({ page, context, outDir, check }) => {
        await page.goto(route, { waitUntil: 'networkidle' });
        await page.screenshot({ path: path.join(outDir, 'before.png'), fullPage: true });

        const fileInput = page.locator('input#pakker[type="file"]');
        check('upload input #pakker present', (await fileInput.count()) === 1);

        const uploadResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/upload/file' &&
            response.request().method() === 'POST',
          { timeout: UPLOAD_TIMEOUT_MS }
        );
        const download = new Promise((resolve) => {
          page.once('download', resolve);
          context.once('page', (popup) => popup.once('download', resolve));
        });

        await dismissCookieBanner(page);
        await fileInput.setInputFiles(source);
        const convertAnyway = page.getByRole('button', { name: 'Convert anyway', exact: true });
        const gate = await Promise.race([
          convertAnyway.waitFor({ timeout: 15_000 }).then(() => 'gate'),
          uploadResponse.then(() => 'posted'),
        ]).catch(() => 'none');
        if (gate === 'gate') {
          await page.screenshot({ path: path.join(outDir, 'gate.png'), fullPage: true });
          check('file-type gate shown, clicked "Convert anyway"', true);
          await convertAnyway.click();
        }
        const response = await uploadResponse;
        check('POST /api/upload/file answered 200', response.status() === 200, response.status());

        const saved = await Promise.race([
          download,
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('no download event')), UPLOAD_TIMEOUT_MS)
          ),
        ]);
        const deckPath = path.join(outDir, saved.suggestedFilename());
        await saved.saveAs(deckPath);
        check('browser downloaded an .apkg', deckPath.endsWith('.apkg'), path.basename(deckPath));

        const deckButton = page.getByRole('button', { name: 'Download deck', exact: true });
        await deckButton.first().waitFor({ timeout: 30_000 }).catch(() => undefined);
        check('success panel shows "Download deck"', (await deckButton.count()) > 0);
        await page.screenshot({ path: path.join(outDir, 'after.png'), fullPage: true });

        const deck = inspectDeck(deckPath);
        fs.writeFileSync(path.join(outDir, 'deck.json'), JSON.stringify(deck, null, 2));
        if (expectedNotes == null) {
          check('deck holds at least one note', deck.note_count > 0, deck.note_count);
        } else {
          check(`deck holds ${expectedNotes} notes`, deck.note_count === expectedNotes, deck.note_count);
        }
      })
    );
  }
  return results.every(Boolean);
}

async function main() {
  const [recipe, ...rest] = process.argv.slice(2);
  const flagValue = (flag) => {
    const at = rest.indexOf(flag);
    return at === -1 ? null : rest[at + 1];
  };
  const flagPositions = ['--route', '--expect-notes'].flatMap((flag) => {
    const at = rest.indexOf(flag);
    return at === -1 ? [] : [at, at + 1];
  });
  const positional = rest.filter((_, index) => !flagPositions.includes(index));
  const route = flagValue('--route') ?? '/upload';
  const expectNotesFlag = flagValue('--expect-notes');
  let passed;
  if (recipe === 'smoke') {
    passed = await smoke(positional[0]);
  } else if (recipe === 'upload') {
    let expectedNotes = null;
    if (expectNotesFlag != null) {
      expectedNotes = Number(expectNotesFlag);
    } else if (positional[0] == null) {
      expectedNotes = DEFAULT_UPLOAD_NOTES;
    }
    passed = await upload(positional[0], route, expectedNotes);
  } else {
    process.stderr.write('usage: drive.mjs smoke <route> | drive.mjs upload [file] [--route /upload] [--expect-notes N]\n');
    process.exit(2);
  }
  process.exit(passed ? 0 : 1);
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exit(1);
});
