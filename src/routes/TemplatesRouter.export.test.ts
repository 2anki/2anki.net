import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const signedIn = vi.hoisted(() => ({ owner: null as number | null }));

vi.mock('./middleware/ipRateLimit', async () => {
  const { passThrough } = await import('../test/rateLimitProbe');
  return { ipRateLimit: () => passThrough };
});

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../data_layer/TemplatesRepository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return { create: vi.fn(), findByOwner: vi.fn(), delete: vi.fn() };
  }),
}));

vi.mock('./middleware/RequireAuthentication', () => {
  const attachOwner = (res: express.Response) => {
    if (signedIn.owner != null) {
      res.locals.owner = signedIn.owner;
    }
  };
  return {
    __esModule: true,
    default: (
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      attachOwner(res);
      if (res.locals.owner == null) {
        res.status(401).json({ message: 'Authentication required' });
        return;
      }
      next();
    },
    OptionalAuthentication: (
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      attachOwner(res);
      next();
    },
  };
});

vi.mock('../lib/templates/exportNoteTypeToApkg', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../lib/templates/exportNoteTypeToApkg')
    >();
  return {
    ...actual,
    exportNoteTypeToApkg: vi.fn(actual.exportNoteTypeToApkg),
  };
});

import TemplatesRouter from './TemplatesRouter';
import { defaultJsonBody } from './middleware/jsonBodyLimits';
import { sendErrorResponse } from './middleware/ErrorHandler';
import { exportNoteTypeToApkg } from '../lib/templates/exportNoteTypeToApkg';
import {
  MAX_EXPORT_FIELDS,
  MAX_EXPORT_PREVIEW_BYTES,
  MAX_EXPORT_TEMPLATES,
} from '../lib/templates/exportBounds';
import { listEditorStarters } from '../services/starters';

interface StarterResponse {
  id: string;
  noteType: { name: string };
  previewData: Record<string, string>;
}

const ZIP_MAGIC = 'PK';

const noteTypeWithCssOfBytes = (bytes: number) => {
  const { noteType } = listEditorStarters()[0];
  return { ...noteType, css: `${noteType.css ?? ''}${'A'.repeat(bytes)}` };
};

describe('POST /api/templates/export', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const app = express();
    app.use(defaultJsonBody());
    app.use(TemplatesRouter());
    app.use(
      (
        err: Error,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction
      ) => sendErrorResponse(res, err)
    );
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    signedIn.owner = null;
    vi.mocked(exportNoteTypeToApkg).mockClear();
  });

  const exportBody = (body: unknown) =>
    fetch(`${baseUrl}/api/templates/export`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  const officialStarters = async (): Promise<StarterResponse[]> => {
    const res = await fetch(`${baseUrl}/api/templates/official`);
    return (await res.json()) as StarterResponse[];
  };

  it('exports every official starter as an .apkg for a signed-out caller', async () => {
    const starters = await officialStarters();
    expect(starters.length).toBeGreaterThan(0);
    for (const starter of starters) {
      const res = await exportBody({
        noteType: starter.noteType,
        previewData: starter.previewData,
      });
      const bytes = Buffer.from(await res.arrayBuffer());
      expect({ id: starter.id, status: res.status }).toEqual({
        id: starter.id,
        status: 200,
      });
      expect(res.headers.get('content-type')).toBe('application/octet-stream');
      expect(bytes.subarray(0, 2).toString('latin1')).toBe(ZIP_MAGIC);
    }
  });

  it('exports every editor starter for a signed-out caller', async () => {
    for (const starter of listEditorStarters()) {
      const res = await exportBody({
        noteType: starter.noteType,
        previewData: starter.previewData,
      });
      await res.arrayBuffer();
      expect({ id: starter.id, status: res.status }).toEqual({
        id: starter.id,
        status: 200,
      });
    }
  });

  it('answers a signed-out 2 MB export with 413 and builds nothing', async () => {
    const res = await exportBody({
      noteType: noteTypeWithCssOfBytes(2 * 1024 * 1024),
    });
    expect(res.status).toBe(413);
    expect(exportNoteTypeToApkg).not.toHaveBeenCalled();
  });

  it('exports a signed-in 2 MB note type as an .apkg', async () => {
    signedIn.owner = 42;
    const res = await exportBody({
      noteType: noteTypeWithCssOfBytes(2 * 1024 * 1024),
    });
    await res.arrayBuffer();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
  });

  it('answers 400 for more card templates than the cap and builds nothing', async () => {
    const { noteType } = listEditorStarters()[0];
    const tmpls = Array.from({ length: MAX_EXPORT_TEMPLATES + 1 }, (_, i) => ({
      ...noteType.tmpls[0],
      name: `Card ${i + 1}`,
      ord: i,
    }));
    const res = await exportBody({ noteType: { ...noteType, tmpls } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: `A note type can have at most ${MAX_EXPORT_TEMPLATES} card types. Remove some and try again.`,
    });
    expect(exportNoteTypeToApkg).not.toHaveBeenCalled();
  });

  it('answers 400 for more fields than the cap and builds nothing', async () => {
    const { noteType } = listEditorStarters()[0];
    const extraFields = Array.from({ length: MAX_EXPORT_FIELDS }, (_, i) => ({
      ...noteType.flds[0],
      name: `Extra ${i + 1}`,
      ord: noteType.flds.length + i,
    }));
    const res = await exportBody({
      noteType: { ...noteType, flds: [...noteType.flds, ...extraFields] },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: `A note type can have at most ${MAX_EXPORT_FIELDS} fields. Remove some and try again.`,
    });
    expect(exportNoteTypeToApkg).not.toHaveBeenCalled();
  });

  it('answers 400 for example field text over the cap and builds nothing', async () => {
    signedIn.owner = 42;
    const { noteType } = listEditorStarters()[0];
    const res = await exportBody({
      noteType,
      previewData: {
        [noteType.flds[0].name]: 'x'.repeat(MAX_EXPORT_PREVIEW_BYTES),
      },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error:
        'The example card text is too long to export. Shorten it and try again.',
    });
    expect(exportNoteTypeToApkg).not.toHaveBeenCalled();
  });
});
