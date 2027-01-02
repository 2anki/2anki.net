import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { createServer } from 'vite';
import { SUPPORTED_LANGUAGES } from '../src/lib/i18n/supportedLanguages';
import { HOME_STYLE_TAG, NAV_PLACEHOLDER } from './prerenderShell';

// The server sends this file for `/` and nothing else. index.html stays the
// bare shell, because every app route without its own page shares it.
export const HOME_FILE = 'home.html';

const WEB_ROOT = resolve(__dirname, '..');
const EMPTY_ROOT = '<div id="root"></div>';
const RENDER_ENTRY = '/src/prerender/renderHomePage.tsx';
const STYLESHEET_HREF = /<link\b[^>]*\bhref="([^"]+\.css)"/g;
const CLASS_ATTRIBUTE = /\bclass="([^"]*)"/g;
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

async function renderHomePage(): Promise<string> {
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
    `<div id="root">${HOME_STYLE_TAG}<div class="pre-home">${NAV_PLACEHOLDER}<main>${page}</main></div></div>`;
  return shell.replace(EMPTY_ROOT, () => filledRoot);
}

export async function emitHomePage(buildDir: string): Promise<string> {
  const shell = readFileSync(join(buildDir, 'index.html'), 'utf8');
  const page = await renderHomePage();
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
