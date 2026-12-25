import express from 'express';
import path from 'path';

const NOTE_TYPE_ASSET_EXTENSIONS = new Set(['.html', '.css', '.json']);

/**
 * src/templates holds the note type HTML, CSS and JSON next to the server's
 * own helper.ts, its tests and, on the box, the .js tsc emits beside them.
 * Only the note type assets are served; everything else falls through to the
 * app router.
 */
export const mountTemplateAssets = (
  app: express.Express,
  templateDir: string
) => {
  const files = express.static(templateDir);
  app.use('/templates', (req, res, next) => {
    const extension = path.extname(req.path).toLowerCase();
    if (NOTE_TYPE_ASSET_EXTENSIONS.has(extension)) {
      files(req, res, next);
      return;
    }
    next();
  });
};
