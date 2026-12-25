import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

import { uploadsHandedOff } from '../../lib/upload/uploadHandOff';

function uploadedFilePaths(req: express.Request): string[] {
  const files: Express.Multer.File[] = req.file ? [req.file] : [];
  if (Array.isArray(req.files)) {
    files.push(...req.files);
  } else if (req.files != null) {
    files.push(...Object.values(req.files).flat());
  }
  const paths = files
    .map((file) => file.path)
    .filter((filePath) => typeof filePath === 'string' && filePath !== '');
  return [...new Set(paths)];
}

function isInsideDir(dir: string, filePath: string): boolean {
  return path.resolve(filePath).startsWith(path.resolve(dir) + path.sep);
}

async function removeInsideDir(
  uploadDir: string,
  filePaths: string[],
  res: express.Response
): Promise<void> {
  const inside = filePaths.filter((filePath) =>
    isInsideDir(uploadDir, filePath)
  );
  const results = await Promise.allSettled(
    inside.map((filePath) => fs.promises.unlink(path.resolve(filePath)))
  );
  const removed = results.filter((r) => r.status === 'fulfilled').length;
  const failed = results.filter(
    (r) =>
      r.status === 'rejected' &&
      (r.reason as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT'
  ).length;
  const outsideDir = filePaths.length - inside.length;
  if (removed + failed + outsideDir === 0) {
    return;
  }
  console.info('[upload] removed temp files no conversion took over', {
    requestId: res.locals.requestId,
    status: res.statusCode,
    removed,
    failed,
    outsideDir,
  });
}

export function removeUnclaimedUploads(
  uploadDir: string | undefined
): express.RequestHandler {
  return function removeUnclaimedUploadsHandler(req, res, next) {
    if (uploadDir != null && uploadDir !== '') {
      res.once('finish', () => {
        if (!uploadsHandedOff(res)) {
          void removeInsideDir(uploadDir, uploadedFilePaths(req), res);
        }
      });
    }
    next();
  };
}
