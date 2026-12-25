import express from 'express';
import { vi } from 'vitest';

import { MAX_FORM_FIELDS } from '../lib/misc/multipartCountLimits';
import {
  answerWithReceivedParts,
  probeForm,
  startProbeServer,
} from '../test/multipartProbe';

const reached = vi.hoisted(() => [] as string[]);

vi.mock('../data_layer', () => ({
  getDatabase: vi.fn().mockReturnValue({}),
}));

vi.mock('../lib/claude/ClaudeService', () => ({
  getAnthropicClient: vi.fn().mockReturnValue({}),
}));

vi.mock('../lib/storage/StorageHandler', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

vi.mock('../controllers/ChatController', () => ({
  __esModule: true,
  default: vi.fn().mockImplementation(function () {
    return {
      sendMessage: (req: express.Request, res: express.Response) => {
        reached.push('sendMessage');
        answerWithReceivedParts(req, res);
      },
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
    res.locals.owner = 42;
    res.locals.subscriber = true;
    next();
  },
}));

import ChatRouter from './ChatRouter';
import { CHAT_MESSAGE_PATH } from './middleware/jsonBodyLimits';

const CHAT_MAX_FILES = 5;

describe('POST chat message part limits', () => {
  let probe: Awaited<ReturnType<typeof startProbeServer>>;

  beforeAll(async () => {
    probe = await startProbeServer(ChatRouter());
  });

  afterAll(async () => {
    await probe.close();
  });

  beforeEach(() => {
    reached.length = 0;
  });

  const post = (form: FormData) =>
    fetch(`${probe.url}${CHAT_MESSAGE_PATH}`, { method: 'POST', body: form });

  it('takes every allowed attachment and form field', async () => {
    const res = await post(
      probeForm({
        fileField: 'files',
        fileCount: CHAT_MAX_FILES,
        fieldCount: MAX_FORM_FIELDS,
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      files: CHAT_MAX_FILES,
      fields: MAX_FORM_FIELDS,
    });
  });

  it('refuses one form field past the cap before the handler runs', async () => {
    const res = await post(probeForm({ fieldCount: MAX_FORM_FIELDS + 1 }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'unknown' });
    expect(reached).toEqual([]);
  });
});
