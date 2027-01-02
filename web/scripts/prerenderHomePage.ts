import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createServer } from 'vite';
import { SUPPORTED_LANGUAGES } from '../src/lib/i18n/supportedLanguages';
import { APP_HANDLES_DROPS_EVENT } from '../src/lib/upload/appHandlesDropsEvent';
import { HOME_STYLE_TAG, NAV_PLACEHOLDER } from './prerenderShell';

// The server sends this file for `/` and nothing else. index.html stays the
// bare shell, because every app route without its own page shares it.
export const HOME_FILE = 'home.html';

const WEB_ROOT = resolve(__dirname, '..');
const EMPTY_ROOT = '<div id="root"></div>';
const RENDER_ENTRY = '/src/prerender/renderHomePage.tsx';
const STYLESHEET_HREF = /<link\b[^>]*\bhref="([^"]+\.css)"/g;
const CLASS_ATTRIBUTE = /\bclass="([^"]*)"/g;
const CONTROL_TAG = /<(?:form|label|button|input|select|textarea)\b[^>]*>/g;
const INPUT_ID = /\bid="([^"]+)"/;
const LABEL_TARGET = /\bfor="([^"]+)"/;
const DEV_ASSET_URL = /\b(?:src|href)="\/(?:src|@fs|node_modules)\//;

// Mirrors the order of createI18nInitOptions: the saved choice, then the
// browser's list. A reader who will get another language keeps the blank start
// they have today instead of an English page that is swapped out. Traditional
// Chinese counts as Chinese here, so it errs towards the blank start.
export const LANGUAGE_GUARD_SCRIPT = `(function () {
  var supported = ${JSON.stringify(SUPPORTED_LANGUAGES)};
  var wanted = [];
  try {
    wanted.push(localStorage.getItem('2anki-language'));
  } catch (e) {}
  wanted = wanted.concat(
    navigator.languages && navigator.languages.length
      ? Array.prototype.slice.call(navigator.languages)
      : navigator.language
  );
  for (var i = 0; i < wanted.length; i++) {
    var code = String(wanted[i] || '').toLowerCase().split(/[-_]/)[0];
    if (supported.indexOf(code) === -1) continue;
    if (code !== 'en') {
      document.documentElement.setAttribute('data-home-prerender', 'off');
    }
    return;
  }
})();`;

// Until the app mounts nothing takes a dropped file, and the browser would open
// or download it. useDrag fires the event once its own listeners are on.
export const DROP_GUARD_SCRIPT = `(function () {
  function refuse(event) {
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
  }
  window.addEventListener('dragover', refuse);
  window.addEventListener('drop', refuse);
  window.addEventListener(
    ${JSON.stringify(APP_HANDLES_DROPS_EVENT)},
    function () {
      window.removeEventListener('dragover', refuse);
      window.removeEventListener('drop', refuse);
    },
    { once: true }
  );
})();`;

// The controls in the built page have no handlers yet: a file picked in one is
// lost when the app mounts. A read-only field does its whole job without the
// app, so it stays live along with its label.
export function makeControlsInert(page: string): string {
  const isReadOnly = (tag: string) => /\sreadonly\b/i.test(tag);
  const readOnlyIds = [...page.matchAll(CONTROL_TAG)]
    .filter(([tag]) => isReadOnly(tag))
    .map(([tag]) => INPUT_ID.exec(tag)?.[1]);
  return page.replace(CONTROL_TAG, (tag) => {
    const target = LABEL_TARGET.exec(tag)?.[1];
    const labelsReadOnly = target != null && readOnlyIds.includes(target);
    return isReadOnly(tag) || labelsReadOnly
      ? tag
      : tag.replace(/^<\w+/, (name) => `${name} inert=""`);
  });
}

export async function renderBuiltHomePage(): Promise<string> {
  const server = await createServer({
    root: WEB_ROOT,
    configFile: join(WEB_ROOT, 'vite.config.ts'),
    mode: 'production',
    logLevel: 'error',
    appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
    server: {
      middlewareMode: true,
      hmr: false,
      ws: false,
      watch: null,
      open: false,
    },
  });
  try {
    const entry = await server.ssrLoadModule(RENDER_ENTRY);
    return await entry.renderHomePage();
  } finally {
    await server.close();
  }
}

function linkedStyles(shell: string, buildDir: string): string {
  return [...shell.matchAll(STYLESHEET_HREF)]
    .map(([, href]) => basename(href))
    .filter((file) => !file.startsWith('css2'))
    .map((file) => readFileSync(join(buildDir, 'assets', file), 'utf8'))
    .join('\n');
}

export function findUnstyledClasses(page: string, css: string): string[] {
  const classes = [...page.matchAll(CLASS_ATTRIBUTE)].flatMap(([, value]) =>
    value.split(/\s+/).filter((name) => name !== '')
  );
  return [...new Set(classes)].filter((name) => !css.includes(`.${name}`));
}

export function buildHomeHtml(shell: string, page: string): string {
  if (!shell.includes(EMPTY_ROOT)) {
    throw new Error('home prerender: index.html has no empty #root');
  }
  const filledRoot =
    `<script id="home-prerender-language">${LANGUAGE_GUARD_SCRIPT}</script>` +
    `<script id="home-prerender-drop-guard">${DROP_GUARD_SCRIPT}</script>` +
    `<div id="root">${HOME_STYLE_TAG}<div class="pre-home">${NAV_PLACEHOLDER}<main>${makeControlsInert(page)}</main></div></div>`;
  return shell.replace(EMPTY_ROOT, () => filledRoot);
}

export async function emitHomePage(buildDir: string): Promise<string> {
  const shell = readFileSync(join(buildDir, 'index.html'), 'utf8');
  const page = await renderBuiltHomePage();
  if (DEV_ASSET_URL.test(page)) {
    throw new Error('home prerender: the page links a file outside the build');
  }
  const unstyled = findUnstyledClasses(page, linkedStyles(shell, buildDir));
  if (unstyled.length > 0) {
    throw new Error(
      `home prerender: no rule in the linked CSS for ${unstyled.join(', ')}`
    );
  }
  writeFileSync(join(buildDir, HOME_FILE), buildHomeHtml(shell, page));
  return HOME_FILE;
}
