import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { legacyDocsRedirectTarget } from '../../src/lib/legacyDocsRedirects';
import { redirectConvertDuplicates } from '../../src/routes/middleware/redirectConvertDuplicates';
import { emitDocsPages } from './prerenderDocsPages';
import {
  emitAnswersPages,
  emitConvertHubPage,
  emitLandingPages,
  emitMetaOnlyPages,
  emitNotionMarketplacePage,
  emitTokushohoPage,
} from './prerenderLandingPages';

const SITE_ORIGIN = 'https://2anki.net';
const WEB_ROOT = join(__dirname, '..');

function toUrlPath(dir: string, root: string): string {
  return `/${relative(root, dir).split(sep).join('/')}`;
}

function emittedPageDirectories(): string[] {
  const buildDir = mkdtempSync(join(tmpdir(), 'link-redirects-'));
  writeFileSync(
    join(buildDir, 'index.html'),
    readFileSync(join(WEB_ROOT, 'index.html'), 'utf8')
  );
  emitLandingPages(buildDir);
  emitNotionMarketplacePage(buildDir);
  emitConvertHubPage(buildDir);
  emitAnswersPages(buildDir);
  emitMetaOnlyPages(buildDir);
  emitTokushohoPage(buildDir);
  emitDocsPages(buildDir);
  const pages = readdirSync(buildDir, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(`${sep}index.html`))
    .map((file) => toUrlPath(join(buildDir, file, '..'), buildDir));
  rmSync(buildDir, { recursive: true, force: true });
  return pages;
}

function publicDirectories(): string[] {
  const publicDir = join(WEB_ROOT, 'public');
  return readdirSync(publicDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => toUrlPath(join(entry.parentPath, entry.name), publicDir));
}

let staticDirectories: ReadonlySet<string> | undefined;

// express.static answers a directory request without its trailing slash with
// a 301 to the slash form, so every prerendered page and public folder is one.
export function directoriesServedWithSlashRedirect(): ReadonlySet<string> {
  staticDirectories ??= new Set([
    ...emittedPageDirectories(),
    ...publicDirectories(),
  ]);
  return staticDirectories;
}

function redirectedByConvertDuplicates(path: string): boolean {
  let redirected = false;
  const res = {
    redirect: () => {
      redirected = true;
    },
  } as unknown as Response;
  const next: NextFunction = () => undefined;
  redirectConvertDuplicates({ path } as Request, res, next);
  return redirected;
}

export function internalPath(href: string): string | null {
  const local = href.startsWith(SITE_ORIGIN)
    ? href.slice(SITE_ORIGIN.length)
    : href;
  if (!local.startsWith('/') || local.startsWith('//')) return null;
  return local.split(/[?#]/)[0];
}

export function answersWithRedirect(href: string): boolean {
  const path = internalPath(href);
  if (path == null || path === '') return false;
  return (
    directoriesServedWithSlashRedirect().has(path) ||
    redirectedByConvertDuplicates(path) ||
    legacyDocsRedirectTarget(path) != null
  );
}
