import { vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const mockRepositoryCreate = vi.hoisted(() => vi.fn());
const signedIn = vi.hoisted(() => ({ owner: 42 as number | null }));

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../data_layer/TemplatesRepository', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      create: mockRepositoryCreate,
      findByOwner: vi.fn(),
      delete: vi.fn(),
    };
  }),
}));

vi.mock('./middleware/RequireAuthentication', () => ({
  __esModule: true,
  default: (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (signedIn.owner == null) {
      res.status(401).json({ message: 'Authentication required' });
      return;
    }
    res.locals.owner = signedIn.owner;
    next();
  },
  OptionalAuthentication: (
    _req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (signedIn.owner != null) {
      res.locals.owner = signedIn.owner;
    }
    next();
  },
}));

import TemplatesRouter from './TemplatesRouter';
import { defaultJsonBody } from './middleware/jsonBodyLimits';
import { listEditorStarters } from '../services/starters';

const EMBEDDED_FONT_CSS = `@font-face { src: url(data:font/woff2;base64,${'A'.repeat(2 * 1024 * 1024)}); }`;

const noteTypeWithEmbeddedFont = () => {
  const { noteType } = listEditorStarters()[0];
  return { ...noteType, css: `${noteType.css ?? ''}${EMBEDDED_FONT_CSS}` };
};

const savedTemplates = () => [
  { id: 'font-note-type', noteType: noteTypeWithEmbeddedFont() },
];

describe('TemplatesRouter behind the app-wide JSON limit', () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const app = express();
    app.use(defaultJsonBody());
    app.use(TemplatesRouter());
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    signedIn.owner = 42;
    mockRepositoryCreate.mockReset();
    mockRepositoryCreate.mockResolvedValue([]);
  });

  const send = (method: string, path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  const savedCssLength = (): number =>
    mockRepositoryCreate.mock.calls[0][0].payload.templates[0].noteType.css
      .length;

  it('saves a 2 MB note type collection with PUT /api/templates/user', async () => {
    const res = await send('PUT', '/api/templates/user', {
      templates: savedTemplates(),
      hiddenIds: [],
    });
    expect(res.status).toBe(200);
    expect(savedCssLength()).toBe(noteTypeWithEmbeddedFont().css.length);
  });

  it('saves a 2 MB note type collection with POST /api/templates/create', async () => {
    const res = await send('POST', '/api/templates/create', {
      templates: { templates: savedTemplates(), hiddenIds: [] },
    });
    expect(res.status).toBe(200);
    expect(savedCssLength()).toBe(noteTypeWithEmbeddedFont().css.length);
  });

  it('exports a 2 MB note type as an .apkg with POST /api/templates/export', async () => {
    const res = await send('POST', '/api/templates/export', {
      noteType: noteTypeWithEmbeddedFont(),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
  });

  it.each([
    ['PUT', '/api/templates/user'],
    ['POST', '/api/templates/create'],
  ])(
    'answers %s %s from a signed-out caller with 401 and saves nothing',
    async (method, path) => {
      signedIn.owner = null;
      const res = await send(method, path, { templates: savedTemplates() });
      expect(res.status).toBe(401);
      expect(mockRepositoryCreate).not.toHaveBeenCalled();
    }
  );
});
