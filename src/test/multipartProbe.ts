import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import cookieParser from 'cookie-parser';

import ErrorHandler from '../routes/middleware/ErrorHandler';

interface ProbeForm {
  fileField?: string;
  fileCount?: number;
  fileName?: string;
  fileType?: string;
  fieldCount?: number;
}

export function probeForm({
  fileField = 'file',
  fileCount = 0,
  fileName = 'probe.bin',
  fileType = '',
  fieldCount = 0,
}: ProbeForm): FormData {
  const form = new FormData();
  for (let index = 0; index < fileCount; index += 1) {
    form.append(fileField, new Blob(['probe'], { type: fileType }), fileName);
  }
  for (let index = 0; index < fieldCount; index += 1) {
    form.append(`probe-${index}`, 'on');
  }
  return form;
}

export function answerWithReceivedParts(
  req: express.Request,
  res: express.Response
): void {
  const files = Array.isArray(req.files) ? req.files.length : 0;
  res.status(200).json({
    files: req.file == null ? files : 1,
    fields: Object.keys(req.body ?? {}).length,
  });
}

export async function startProbeServer(router: express.Router) {
  const app = express();
  app.use(cookieParser());
  app.use(router);
  app.use(
    (
      err: Error,
      req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      void ErrorHandler(res, req, err);
    }
  );
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
