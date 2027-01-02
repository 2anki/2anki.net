import express from 'express';
import path from 'path';

export const INDEX_HTML_CACHE_CONTROL = 'no-cache, must-revalidate';
export const PRIVATE_INDEX_HTML_CACHE_CONTROL = `private, ${INDEX_HTML_CACHE_CONTROL}`;

const SHELL_PATHS = new Set(['/', '/index.html']);

// web/public/_redirects is Netlify's config for deploy previews. It is copied
// into the build like any public file, but on 2anki.net it is not a page: its
// `:splat` placeholder gets crawled as a link. home.html is the prerendered
// home page, which sendIndex sends at `/`; its own path would be a duplicate.
const UNSERVED_PATHS = new Set(['/_redirects', '/home.html']);

/**
 * Serves the built web assets. The shell itself (`/` and `/index.html`) is
 * deliberately NOT served from disk here: DefaultRouter sends it through
 * sendIndex, which stamps the visitor's consent region and the legal
 * prerender onto it. `index: false` covers the directory request; the
 * explicit skip covers a direct `/index.html` request, which express.static
 * would otherwise still answer.
 */
export const mountWebBuild = (app: express.Express, buildDir: string) => {
  app.use(
    '/assets',
    express.static(path.join(buildDir, 'assets'), {
      immutable: true,
      maxAge: '1y',
    })
  );
  const files = express.static(buildDir, { index: false });
  app.use((req, res, next) => {
    if (SHELL_PATHS.has(req.path) || UNSERVED_PATHS.has(req.path)) {
      next();
      return;
    }
    files(req, res, next);
  });
};
