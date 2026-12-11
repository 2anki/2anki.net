import type { Page } from '@playwright/test';

export const SIGN_UP_PROMPT = 'Create a free account';

const IGNORED_CONSOLE_NOISE = [
  'hotjar',
  'youtube',
  'favicon',
  'failed to load resource',
];

export interface Observations {
  consoleErrors: string[];
  pageErrors: string[];
  apiServerErrors: string[];
  signUpPromptSightings: string[];
}

export function observe(page: Page): Observations {
  const observations: Observations = {
    consoleErrors: [],
    pageErrors: [],
    apiServerErrors: [],
    signUpPromptSightings: [],
  };
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const text = message.text();
    const lower = text.toLowerCase();
    if (IGNORED_CONSOLE_NOISE.some((noise) => lower.includes(noise))) return;
    observations.consoleErrors.push(text);
  });
  page.on('pageerror', (error) => {
    observations.pageErrors.push(error.message);
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.pathname.startsWith('/api/') && response.status() >= 500) {
      observations.apiServerErrors.push(`${response.status()} ${url.pathname}`);
    }
  });
  return observations;
}

export async function watchForSignUpPrompt(
  page: Page,
  observations: Observations
): Promise<void> {
  await page.exposeFunction('__reportSignUpPrompt', (path: string) => {
    observations.signUpPromptSightings.push(path);
  });
  await page.addInitScript((prompt) => {
    const report = (
      globalThis as unknown as {
        __reportSignUpPrompt?: (path: string) => Promise<void>;
      }
    ).__reportSignUpPrompt;
    let reported = false;
    let scheduled = false;
    const look = () => {
      scheduled = false;
      if (reported || !document.body?.innerText.includes(prompt)) return;
      reported = true;
      void report?.(location.pathname);
    };
    new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(look);
    }).observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }, SIGN_UP_PROMPT);
}

const NAVIGATION_RACE = /Execution context was destroyed|navigat/i;
const NAVIGATION_RETRIES = 3;

export async function acrossNavigation<T>(
  page: Page,
  read: () => Promise<T>
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await read();
    } catch (error) {
      const raced =
        error instanceof Error && NAVIGATION_RACE.test(error.message);
      if (!raced || attempt >= NAVIGATION_RETRIES) throw error;
      await page.waitForLoadState('load');
    }
  }
}

export interface PageFacts {
  overflowPx: number;
  bannerCoversChooseFilesAtLanding: boolean;
  unreachablePrimary: string | null;
  width: number;
  height: number;
  path: string;
}

const PRIMARY_LABELS = [
  'Cancel upload',
  'Stop waiting',
  'Try again',
  'Convert anyway',
  'Download deck',
  'Download',
];

export async function readPageFacts(page: Page): Promise<PageFacts> {
  return acrossNavigation(page, () => readPageFactsOnce(page));
}

async function readPageFactsOnce(page: Page): Promise<PageFacts> {
  return page.evaluate(
    ({ primaryLabels }) => {
      const isShown = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return (
          rect.width > 0 &&
          rect.height > 0 &&
          getComputedStyle(element).visibility !== 'hidden'
        );
      };
      const banner = document.querySelector('[data-testid="cookie-banner"]');
      const bannerTop =
        banner != null && isShown(banner)
          ? banner.getBoundingClientRect().top
          : null;

      const chooseFiles = [
        ...document.querySelectorAll('[class*="chooseButton"]'),
      ].find(isShown);
      const labelled = [...document.querySelectorAll('button')].find(
        (button) =>
          isShown(button) &&
          primaryLabels.includes(button.textContent?.trim() ?? '')
      );
      const primary = labelled ?? chooseFiles ?? null;

      const coversAtCentre = (element: Element) => {
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        if (y < 0 || y > innerHeight || x < 0 || x > innerWidth) return false;
        const hit = document.elementFromPoint(x, y);
        return banner != null && hit != null && banner.contains(hit);
      };

      const reachable = (element: Element) => {
        if (bannerTop == null) return true;
        const rect = element.getBoundingClientRect();
        const overlap = rect.bottom - bannerTop;
        if (overlap <= 0) return true;
        const maxScroll =
          document.documentElement.scrollHeight -
          document.documentElement.clientHeight;
        return scrollY + overlap <= maxScroll + 1 && rect.height <= bannerTop;
      };

      return {
        overflowPx:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
        bannerCoversChooseFilesAtLanding:
          scrollY === 0 &&
          chooseFiles != null &&
          primary === chooseFiles &&
          coversAtCentre(chooseFiles),
        unreachablePrimary:
          primary != null && !reachable(primary)
            ? (primary.textContent?.trim() ?? 'primary control')
            : null,
        width: innerWidth,
        height: innerHeight,
        path: location.pathname,
      };
    },
    { primaryLabels: PRIMARY_LABELS }
  );
}

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface FocusPosition {
  url: string;
  onBody: boolean;
  onLastTabbable: boolean;
}

export async function readFocusPosition(page: Page): Promise<FocusPosition> {
  return acrossNavigation(page, () =>
    page.evaluate((selector) => {
      const active = document.activeElement;
      const tabbable = [...document.querySelectorAll(selector)].filter(
        (element) => {
          const rect = element.getBoundingClientRect();
          return (
            rect.width > 0 &&
            rect.height > 0 &&
            getComputedStyle(element).visibility !== 'hidden'
          );
        }
      );
      return {
        url: location.href,
        onBody: active == null || active === document.body,
        onLastTabbable: active != null && active === tabbable.at(-1),
      };
    }, TABBABLE)
  );
}
