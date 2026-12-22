import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findRoutePreload } from './App';
import {
  emitAnswersPages,
  emitConvertHubPage,
  emitLandingPages,
  emitMetaOnlyPages,
  emitNotionMarketplacePage,
  emitTokushohoPage,
} from '../scripts/prerenderLandingPages';
import { emitDocsPages } from '../scripts/prerenderDocsPages';

const EAGERLY_LOADED = new Set(['/upload', '/about', '/contact']);

function prerenderedPathnames(): string[] {
  const buildDir = mkdtempSync(join(tmpdir(), '2anki-preload-'));
  writeFileSync(
    join(buildDir, 'index.html'),
    '<html lang="en"><head></head><body><div id="root"></div></body></html>'
  );
  return [
    ...emitLandingPages(buildDir),
    emitNotionMarketplacePage(buildDir),
    emitConvertHubPage(buildDir),
    ...emitAnswersPages(buildDir),
    ...emitMetaOnlyPages(buildDir),
    emitTokushohoPage(buildDir),
    ...emitDocsPages(buildDir),
  ].map((file) => `/${relative(buildDir, dirname(file))}`);
}

describe('findRoutePreload', () => {
  it('covers every prerendered page whose route is code split', () => {
    const uncovered = prerenderedPathnames().filter(
      (pathname) =>
        !EAGERLY_LOADED.has(pathname) && findRoutePreload(pathname) == null
    );

    expect(uncovered).toEqual([]);
  });

  it('matches a doc address with a trailing slash', () => {
    expect(findRoutePreload('/documentation/cards/card-options/')).toBeTypeOf(
      'function'
    );
  });

  it.each([
    '/documentation/reference/privacy',
    '/documentation/reference/terms',
    '/documentation/misc/privacy-policy',
    '/documentation/misc/terms-of-service',
  ])('covers the legal page the server fills in at %s', (pathname) => {
    expect(findRoutePreload(pathname)).toBeTypeOf('function');
  });

  it('has nothing to load for an app page that is not prerendered', () => {
    expect(findRoutePreload('/downloads')).toBeUndefined();
  });
});
