import {
  test,
  errors,
  type Browser,
  type Page,
  type Route,
} from '@playwright/test';
import * as fc from 'fast-check';
import { COOKIE_CONSENT_COOKIE } from '../../src/lib/consent/cookies';
import {
  VISITOR_STATES,
  type VisitorState,
} from '../../src/test/visitorStates';
import {
  acrossNavigation,
  observe,
  readFocusPosition,
  readPageFacts,
  watchForSignUpPrompt,
  type Observations,
  type PageFacts,
} from './uiInvariants';

function setting(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value === '' ? undefined : value;
}

function numberSetting(name: string, fallback: number): number {
  const value = Number(setting(name) ?? fallback);
  if (!Number.isInteger(value)) {
    throw new TypeError(`${name} must be an integer`);
  }
  return value;
}

const RUNS = numberSetting('PROPERTY_RUNS', 20);
const BUDGET_MS = numberSetting('PROPERTY_BUDGET_MS', 300_000);
const SEED = numberSetting('PROPERTY_SEED', Date.now() % 2_147_483_647);
const REPLAY_PATH = setting('PROPERTY_PATH');
const STEPS_REPLAY_PATH = setting('PROPERTY_REPLAY_PATH');
const PASS_UNMOCKED_API_TO_MOCK_SERVER =
  process.env.PLAYWRIGHT_WITH_MOCK === 'true';
const CLICK_TIMEOUT_MS = 1_500;
const STEP_TIMEOUT_MS = 15_000;
const UPLOAD_START_WAIT_MS = 500;
const UPLOAD_ANSWER_WAIT_MS = 5_000;
const POLL_MS = 50;

interface BannerGap {
  path: FlowPath;
  minWidth: number;
  maxWidth: number;
  maxHeight: number;
}

const KNOWN_BANNER_GAPS_ON_MAIN: ReadonlyArray<BannerGap> = [
  { path: '/', minWidth: 320, maxWidth: 374, maxHeight: 749 },
  { path: '/', minWidth: 481, maxWidth: 1279, maxHeight: 699 },
];

const PATHS = ['/', '/upload'] as const;
type FlowPath = (typeof PATHS)[number];

const FILES = [
  { name: 'notes.txt', mimeType: 'text/plain' },
  { name: 'notes.md', mimeType: 'text/markdown' },
  { name: 'notes.csv', mimeType: 'text/csv' },
  { name: 'notes.html', mimeType: 'text/html' },
  { name: 'lecture.pdf', mimeType: 'application/pdf' },
  { name: 'export.zip', mimeType: 'application/zip' },
  {
    name: 'slides.pptx',
    mimeType:
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  },
] as const;
type FlowFile = (typeof FILES)[number];

const UPLOAD_OUTCOMES = [
  'deck',
  'slow deck',
  'dropped connection',
  'limit reached',
] as const;
type UploadOutcome = (typeof UPLOAD_OUTCOMES)[number];

interface Model {
  readonly session: string;
}

interface Real {
  page: Page;
  session: VisitorState;
  observations: Observations;
  nextUpload: UploadOutcome;
  firstVisitView: boolean;
  focusFellToBody: boolean;
  uploadsStarted: number;
  uploadsAnswered: number;
}

interface UploadCount {
  started: number;
  answered: number;
}

function uploadCount(real: Real): UploadCount {
  return { started: real.uploadsStarted, answered: real.uploadsAnswered };
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForUploadAnswer(
  real: Real,
  before: UploadCount
): Promise<void> {
  const startBy = Date.now() + UPLOAD_START_WAIT_MS;
  while (real.uploadsStarted === before.started && Date.now() < startBy) {
    await pause(POLL_MS);
  }
  if (real.uploadsStarted === before.started) return;
  const answerBy = Date.now() + UPLOAD_ANSWER_WAIT_MS;
  while (real.uploadsAnswered === before.answered && Date.now() < answerBy) {
    await pause(POLL_MS);
  }
  if (real.nextUpload !== 'limit reached') return;
  try {
    await real.page.waitForURL('**/limit**', { timeout: STEP_TIMEOUT_MS });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
  }
}

class InvariantViolation extends Error {
  constructor(invariant: string, facts: PageFacts, after: string) {
    super(
      `${invariant} (after ${after}, at ${facts.width}x${facts.height} on ${facts.path})`
    );
    this.name = 'InvariantViolation';
  }
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded');
  await acrossNavigation(page, () => settleOnce(page));
}

async function settleOnce(page: Page): Promise<void> {
  await page.evaluate(
    ({ stableFrames, maxFrames }) =>
      new Promise<void>((resolve) => {
        const layout = () =>
          [
            document.documentElement.scrollHeight,
            document
              .querySelector('[data-testid="cookie-banner"]')
              ?.getBoundingClientRect().top,
            document
              .querySelector('[class*="chooseButton"]')
              ?.getBoundingClientRect().top,
          ].join();
        let previous = layout();
        let unchanged = 0;
        let frames = 0;
        const tick = () => {
          const current = layout();
          unchanged = current === previous ? unchanged + 1 : 0;
          previous = current;
          frames += 1;
          if (unchanged >= stableFrames || frames >= maxFrames) {
            resolve();
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    { stableFrames: 5, maxFrames: 90 }
  );
}

function isKnownBannerGap(facts: PageFacts): boolean {
  return KNOWN_BANNER_GAPS_ON_MAIN.some(
    (gap) =>
      gap.path === facts.path &&
      facts.width >= gap.minWidth &&
      facts.width <= gap.maxWidth &&
      facts.height <= gap.maxHeight
  );
}

async function assertInvariants(real: Real, after: string): Promise<void> {
  const facts = await readPageFacts(real.page);
  const { consoleErrors, pageErrors, apiServerErrors, signUpPromptSightings } =
    real.observations;
  const fail = (invariant: string) => {
    throw new InvariantViolation(invariant, facts, after);
  };
  if (pageErrors.length > 0) fail(`uncaught exception: ${pageErrors[0]}`);
  if (consoleErrors.length > 0) fail(`console error: ${consoleErrors[0]}`);
  if (apiServerErrors.length > 0) fail(`/api answered ${apiServerErrors[0]}`);
  if (facts.overflowPx > 1)
    fail(`horizontal overflow of ${facts.overflowPx}px`);
  if (
    !real.session.isLoggedIn &&
    real.firstVisitView &&
    facts.bannerCoversChooseFilesAtLanding &&
    !isKnownBannerGap(facts)
  ) {
    fail('cookie banner covers Choose files where the visitor lands');
  }
  if (facts.unreachablePrimary != null) {
    fail(
      `"${facts.unreachablePrimary}" cannot be scrolled clear of the banner`
    );
  }
  if (real.focusFellToBody) fail('Tab moved focus to <body>');
  if (real.session.isLoggedIn && signUpPromptSightings.length > 0) {
    fail(
      `a signed-in session was shown "Create a free account" on ${signUpPromptSightings[0]}`
    );
  }
}

abstract class Step implements fc.AsyncCommand<Model, Real> {
  protected readonly keepsFirstVisitView: boolean = false;

  check(): boolean {
    return true;
  }

  protected abstract act(real: Real): Promise<void>;

  async run(_model: Model, real: Real): Promise<void> {
    await this.act(real);
    real.firstVisitView &&= this.keepsFirstVisitView;
    await settle(real.page);
    await assertInvariants(real, this.toString());
  }

  abstract toString(): string;
}

async function clickIfShown(page: Page, name: string): Promise<void> {
  const button = page
    .getByRole('button', { name, exact: true })
    .filter({ visible: true })
    .first();
  if ((await button.count()) === 0) return;
  try {
    await button.click({ timeout: CLICK_TIMEOUT_MS });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
  }
}

class Resize extends Step {
  protected readonly keepsFirstVisitView = true;

  constructor(
    private readonly width: number,
    private readonly height: number
  ) {
    super();
  }

  protected async act({ page }: Real): Promise<void> {
    await page.setViewportSize({ width: this.width, height: this.height });
  }

  toString(): string {
    return `resize(${this.width}x${this.height})`;
  }
}

class Visit extends Step {
  constructor(private readonly path: FlowPath) {
    super();
  }

  protected async act({ page }: Real): Promise<void> {
    await page.goto(this.path, { waitUntil: 'load' });
  }

  toString(): string {
    return `visit(${this.path})`;
  }
}

class ChooseFile extends Step {
  constructor(
    private readonly file: FlowFile,
    private readonly outcome: UploadOutcome
  ) {
    super();
  }

  protected async act(real: Real): Promise<void> {
    const input = real.page.locator('#pakker');
    if ((await input.count()) === 0) return;
    real.nextUpload = this.outcome;
    const before = uploadCount(real);
    await input.setInputFiles({
      name: this.file.name,
      mimeType: this.file.mimeType,
      buffer: Buffer.from(`Front\tBack\nWhat is ${this.file.name}?\tA file\n`),
    });
    await waitForUploadAnswer(real, before);
  }

  toString(): string {
    return `choose(${this.file.name} -> ${this.outcome})`;
  }
}

class ClickButton extends Step {
  constructor(private readonly name: string) {
    super();
  }

  protected async act(real: Real): Promise<void> {
    const before = uploadCount(real);
    await clickIfShown(real.page, this.name);
    await waitForUploadAnswer(real, before);
  }

  toString(): string {
    return `click("${this.name}")`;
  }
}

class AnswerCookieBanner extends Step {
  constructor(private readonly choice: 'Accept all' | 'Only necessary') {
    super();
  }

  protected async act({ page }: Real): Promise<void> {
    await clickIfShown(page, this.choice);
  }

  toString(): string {
    return `cookieBanner("${this.choice}")`;
  }
}

class ReopenCookieBanner extends Step {
  protected async act({ page }: Real): Promise<void> {
    if (await page.getByTestId('cookie-banner').isVisible()) return;
    await page.context().clearCookies({ name: COOKIE_CONSENT_COOKIE });
    await page.reload({ waitUntil: 'load' });
  }

  toString(): string {
    return 'reopenCookieBanner';
  }
}

class HistoryStep extends Step {
  constructor(private readonly direction: 'back' | 'forward') {
    super();
  }

  protected async act({ page }: Real): Promise<void> {
    if (this.direction === 'forward') {
      await page.goForward({ waitUntil: 'load' });
      return;
    }
    await page.goBack({ waitUntil: 'load' });
    if (page.url() === 'about:blank') {
      await page.goForward({ waitUntil: 'load' });
    }
  }

  toString(): string {
    return this.direction;
  }
}

class Tab extends Step {
  constructor(private readonly presses: number) {
    super();
  }

  protected async act(real: Real): Promise<void> {
    for (let press = 0; press < this.presses; press += 1) {
      const before = await readFocusPosition(real.page);
      await real.page.keyboard.press('Tab');
      const after = await readFocusPosition(real.page);
      const samePage = after.url === before.url;
      if (
        samePage &&
        after.onBody &&
        !before.onBody &&
        !before.onLastTabbable
      ) {
        real.focusFellToBody = true;
        return;
      }
    }
  }

  toString(): string {
    return `tab(x${this.presses})`;
  }
}

const PHONE_LAYOUT_MAX_WIDTH = 480;
const widthArb = fc.oneof(
  {
    arbitrary: fc.integer({ min: 320, max: PHONE_LAYOUT_MAX_WIDTH }),
    weight: 3,
  },
  {
    arbitrary: fc.integer({ min: PHONE_LAYOUT_MAX_WIDTH + 1, max: 1280 }),
    weight: 1,
  }
);
const heightArb = fc.oneof(
  { arbitrary: fc.integer({ min: 640, max: 760 }), weight: 3 },
  { arbitrary: fc.integer({ min: 761, max: 900 }), weight: 1 }
);
const SIGNED_OUT = VISITOR_STATES.filter((state) => !state.isLoggedIn);
const SIGNED_IN = VISITOR_STATES.filter((state) => state.isLoggedIn);
const sessionArb = fc.oneof(
  {
    arbitrary: fc.constantFrom(...SIGNED_OUT.map((state) => state.name)),
    weight: 3,
  },
  {
    arbitrary: fc.constantFrom(...SIGNED_IN.map((state) => state.name)),
    weight: 1,
  }
);
const viewportArb = fc.record({ width: widthArb, height: heightArb });

interface Viewport {
  width: number;
  height: number;
}

interface Landing {
  path: FlowPath;
  viewport: Viewport;
  rotations: ReadonlyArray<Viewport>;
}

const landingArb: fc.Arbitrary<Landing> = fc.record({
  path: fc.constantFrom(...PATHS),
  viewport: viewportArb,
  rotations: fc.array(viewportArb, { maxLength: 3 }),
});
const resizeArb = fc
  .tuple(widthArb, heightArb)
  .map(([w, h]) => new Resize(w, h));

const stepArbs: fc.Arbitrary<Step>[] = [
  resizeArb,
  resizeArb,
  fc.constantFrom(...PATHS).map((path) => new Visit(path)),
  fc
    .tuple(fc.constantFrom(...FILES), fc.constantFrom(...UPLOAD_OUTCOMES))
    .map(([file, outcome]) => new ChooseFile(file, outcome)),
  fc
    .constantFrom('Cancel upload', 'Stop waiting')
    .map((name) => new ClickButton(name)),
  fc.constant(new ClickButton('Try again')),
  fc.constant(new ClickButton('Convert anyway')),
  fc
    .constantFrom('Accept all', 'Only necessary')
    .map((choice) => new AnswerCookieBanner(choice)),
  fc.constant(new ReopenCookieBanner()),
  fc.constantFrom('back', 'forward').map((d) => new HistoryStep(d)),
  fc.integer({ min: 1, max: 4 }).map((presses) => new Tab(presses)),
];

function json(body: unknown, status = 200) {
  return {
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  };
}

async function mockBackend(page: Page, real: Real): Promise<void> {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await page.route('**/api/**', (route) =>
    PASS_UNMOCKED_API_TO_MOCK_SERVER
      ? route.continue()
      : route.fulfill(json({}))
  );
  await page.route('**/api/upload/mine**', (route) => route.fulfill(json([])));
  await page.route('**/api/upload/jobs**', (route) => route.fulfill(json([])));
  await page.route('**/api/users/debug/locals**', (route) =>
    route.fulfill(json(real.session.userLocals))
  );
  await page.route('**/api/users/usage**', (route) =>
    route.fulfill(
      real.session.cardUsage == null
        ? json({ message: 'Not authenticated' }, 401)
        : json(real.session.cardUsage)
    )
  );
  await page.route('**/api/upload/file', async (route) => {
    real.uploadsStarted += 1;
    try {
      await answerUpload(route, real);
    } finally {
      real.uploadsAnswered += 1;
    }
  });
}

async function answerUpload(route: Route, real: Real): Promise<void> {
  const outcome = real.nextUpload;
  await pause(outcome === 'slow deck' ? 1_500 : 250);
  if (outcome === 'dropped connection') {
    await route.abort('connectionaborted');
    return;
  }
  if (outcome === 'limit reached') {
    await route.fulfill({
      status: 302,
      headers: {
        location: real.session.isLoggedIn
          ? '/limit?kind=card_count'
          : '/limit?kind=anonymous&cards=40',
      },
    });
    return;
  }
  await route.fulfill({
    status: 200,
    contentType: 'application/octet-stream',
    headers: { 'X-Card-Count': '12' },
    body: Buffer.from('fake-apkg'),
  });
}

function visitorState(name: string): VisitorState {
  const state = VISITOR_STATES.find((candidate) => candidate.name === name);
  if (state == null) throw new Error(`unknown visitor state ${name}`);
  return state;
}

async function runSequence(
  browser: Browser,
  baseURL: string,
  session: VisitorState,
  landing: Landing,
  steps: Iterable<fc.AsyncCommand<Model, Real>>
): Promise<void> {
  const context = await browser.newContext({
    baseURL,
    viewport: landing.viewport,
  });
  try {
    context.setDefaultTimeout(STEP_TIMEOUT_MS);
    context.setDefaultNavigationTimeout(STEP_TIMEOUT_MS);
    const page = await context.newPage();
    const observations = observe(page);
    const real: Real = {
      page,
      session,
      observations,
      nextUpload: 'deck',
      firstVisitView: true,
      focusFellToBody: false,
      uploadsStarted: 0,
      uploadsAnswered: 0,
    };
    await mockBackend(page, real);
    await watchForSignUpPrompt(page, observations);
    await page.goto(landing.path, { waitUntil: 'load' });
    await settle(page);
    await assertInvariants(real, 'landing');
    for (const viewport of landing.rotations) {
      await page.setViewportSize(viewport);
      await settle(page);
      await assertInvariants(
        real,
        `landing resized to ${viewport.width}x${viewport.height}`
      );
    }
    await fc.asyncModelRun(
      () => ({ model: { session: session.name }, real }),
      steps
    );
  } finally {
    await context.close();
  }
}

function replayCommand(seed: number, path: string, steps: unknown): string {
  const stepsPath = /replayPath="([^"]*)"/.exec(String(steps))?.[1];
  const stepsPart =
    stepsPath == null ? '' : ` PROPERTY_REPLAY_PATH=${stepsPath}`;
  return `PROPERTY_SEED=${seed} PROPERTY_PATH=${path}${stepsPart}`;
}

test('the upload drop zone keeps its invariants under random visitor actions', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(BUDGET_MS + 60_000);
  console.info(`[property] seed=${SEED} runs=${RUNS} budget=${BUDGET_MS}ms`);
  let replay = `PROPERTY_SEED=${SEED}`;
  try {
    await fc.assert(
      fc.asyncProperty(
        sessionArb,
        landingArb,
        fc.commands(stepArbs, {
          maxCommands: 10,
          replayPath: STEPS_REPLAY_PATH,
        }),
        (sessionName, landing, steps) =>
          runSequence(
            browser,
            baseURL ?? '',
            visitorState(sessionName),
            landing,
            steps
          )
      ),
      {
        seed: SEED,
        path: REPLAY_PATH,
        numRuns: REPLAY_PATH == null ? RUNS : 1,
        endOnFailure: REPLAY_PATH != null,
        plugins: [
          fc.interruptAfterTimeLimit(BUDGET_MS),
          () => ({
            onAllRunsComplete: (details) => {
              console.info(
                `[property] ran ${details.numRuns} of ${RUNS}` +
                  (details.interrupted
                    ? ` (stopped at the ${BUDGET_MS}ms budget)`
                    : '')
              );
              if (
                details.counterexample != null &&
                details.counterexamplePath != null
              ) {
                replay = replayCommand(
                  SEED,
                  details.counterexamplePath,
                  details.counterexample[2]
                );
              }
            },
          }),
        ],
      }
    );
  } catch (error) {
    if (error instanceof Error) {
      console.info(`[property] replay: ${replay}`);
      throw new Error(`${error.message}\nReplay: ${replay}`, {
        cause: error.cause,
      });
    }
    throw error;
  }
});
