import { onTestFinished, vi, type Mock } from 'vitest';
import { Request, Response } from 'express';

vi.mock('../data_layer', async () =>
  (await import('../test/fakes/aiBudgetEdge')).unreachableDatabaseModule()
);

vi.mock('../data_layer/createAiCreditReaders', async () =>
  (await import('../test/fakes/aiBudgetEdge')).fakeAiCreditReadersModule()
);

vi.mock('../data_layer/AiUsageMetricsRepository', async (importActual) =>
  (await import('../test/fakes/aiBudgetEdge')).quietAiUsageMetricsModule(
    await importActual()
  )
);

vi.mock('../services/events/eventsSinkInstance', async () =>
  (await import('../test/fakes/aiBudgetEdge')).quietEventsSinkModule()
);

import ChatController from './ChatController';
import { ChatUseCase } from '../usecases/chat/ChatUseCase';
import { InMemoryChatMessagesRepository } from '../data_layer/ChatMessagesRepository';
import { InMemoryConversationsRepository } from '../data_layer/ConversationsRepository';
import {
  conversionChildInProcess,
  gate,
} from '../test/fakes/conversionChildInProcess';
import { wordDocumentWithText } from '../test/fakes/chatWordDocuments';
import { convertDocxToHTMLWithoutImages } from '../infrastracture/adapters/fileConversion/convertDocxToHTML';
import { CHAT_DOCX_RUN_LIMIT_MS } from '../lib/conversionPool';
import {
  CHAT_DOCX_QUEUE_WAIT_LIMIT_MS,
  type ConversionProcessPool,
} from '../lib/conversionProcessPool';
import { resetAiSpendClaims } from '../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../lib/claude/aiCredits/inflightReservations';
import {
  aiBudgetEdge,
  resetAiBudgetEdge,
  spendEveryCredit,
} from '../test/fakes/aiBudgetEdge';
import { fakeAnthropicStreaming } from '../test/fakes/anthropicClient';

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const OWNER = 42;
const OTHER_ACCOUNT = '7';
const BUSY_MESSAGE =
  "We're busy and couldn't read your Word file in time. Send your message again in a moment.";
const UNREADABLE_MESSAGE =
  "Couldn't read an attached Word file. Try again, or attach it as a PDF.";

function buildController() {
  const { client, stream } = fakeAnthropicStreaming([
    { type: 'text', text: 'answer' },
  ]);
  const useCase = new ChatUseCase(
    new InMemoryChatMessagesRepository(),
    new InMemoryConversationsRepository(),
    client
  );
  return {
    anthropic: { messages: { stream } },
    controller: new ChatController(useCase),
  };
}

function buildRes(): Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn(),
    end: vi.fn(),
    locals: { owner: OWNER, chat_consent_at: new Date() },
  } as unknown as Response;
}

function wordFile(buffer: Buffer): Express.Multer.File {
  return {
    fieldname: 'files',
    originalname: 'notes.docx',
    encoding: '7bit',
    mimetype: DOCX_MIME,
    size: buffer.length,
    buffer,
    stream: null as never,
    destination: '',
    filename: '',
    path: '',
  };
}

function sendWord(controller: ChatController, res: Response, docx: Buffer) {
  const req = {
    body: { content: 'Make cards' },
    files: [wordFile(docx)],
  } as unknown as Request;
  return controller.sendMessage(req, res);
}

function writtenEvents(res: Response): Array<{ event: string; data: unknown }> {
  const calls = (res.write as Mock).mock.calls as Array<[string]>;
  return calls.map(([raw]) => ({
    event: /^event: (.+)$/m.exec(raw)?.[1] ?? '',
    data: JSON.parse(/^data: (.+)$/m.exec(raw)?.[1] ?? 'null'),
  }));
}

async function untilChatWordTaskQueued(pool: ConversionProcessPool) {
  while (pool.describe().queueSize === 0) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function useFakeClock() {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'Date',
    ],
  });
  onTestFinished(() => {
    vi.useRealTimers();
  });
}

const HELD_DOCUMENT = wordDocumentWithText('held by another account');
const CHAT_DOCUMENT = wordDocumentWithText('Mitochondria make ATP.');

describe('ChatController.sendMessage with a Word attachment', () => {
  beforeEach(() => {
    resetAiSpendClaims();
    resetInflightReservations();
    resetAiBudgetEdge();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads a normal Word file into the prompt and answers', async () => {
    conversionChildInProcess();
    const { anthropic, controller } = buildController();
    const res = buildRes();

    await sendWord(controller, res, CHAT_DOCUMENT);

    const prompt = anthropic.messages.stream.mock.calls[0][0].messages.at(-1)
      .content as string;
    expect(prompt).toContain('<file name="notes.docx">');
    expect(prompt).toContain('Mitochondria make ATP.');
    expect(writtenEvents(res)).toContainEqual(
      expect.objectContaining({ event: 'done' })
    );
    expect(aiBudgetEdge.balanceReads).toBe(1);
  });

  it('says the credits are spent and never reads the Word file when the balance is used up', async () => {
    const { childTasks } = conversionChildInProcess();
    spendEveryCredit();
    const { anthropic, controller } = buildController();
    const res = buildRes();

    await sendWord(controller, res, CHAT_DOCUMENT);

    expect(writtenEvents(res)).toEqual([
      { event: 'error', data: { type: 'ai_credits_exhausted' } },
    ]);
    expect(childTasks).not.toHaveBeenCalled();
    expect(anthropic.messages.stream).not.toHaveBeenCalled();
    expect(aiBudgetEdge.balanceReads).toBe(1);
  });

  it('says the Word file could not be read when it is corrupt', async () => {
    conversionChildInProcess();
    const { anthropic, controller } = buildController();
    const res = buildRes();
    const corrupt = Buffer.concat([
      Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      Buffer.alloc(40),
    ]);

    await sendWord(controller, res, corrupt);

    expect(writtenEvents(res)).toEqual([
      {
        event: 'error',
        data: { type: 'attachment_unreadable', message: UNREADABLE_MESSAGE },
      },
    ]);
    expect(anthropic.messages.stream).not.toHaveBeenCalled();
  });

  it('says the server is busy when another account holds the Word lane past the queue limit', async () => {
    useFakeClock();
    const held = gate();
    onTestFinished(held.open);
    const { pool } = conversionChildInProcess(async (data) => {
      if (data.equals(HELD_DOCUMENT)) await held.opened;
      return convertDocxToHTMLWithoutImages(data);
    });
    pool.start();
    pool
      .runTask({ type: 'docx-html', data: HELD_DOCUMENT }, undefined, {
        kind: 'chat-docx',
        owner: OTHER_ACCOUNT,
      })
      .catch(() => {});
    const { anthropic, controller } = buildController();
    const res = buildRes();

    const sent = sendWord(controller, res, CHAT_DOCUMENT);
    await untilChatWordTaskQueued(pool);
    await vi.advanceTimersByTimeAsync(CHAT_DOCX_QUEUE_WAIT_LIMIT_MS + 5_000);
    await sent;

    expect(writtenEvents(res)).toEqual([
      {
        event: 'error',
        data: { type: 'attachment_busy', message: BUSY_MESSAGE },
      },
    ]);
    expect(anthropic.messages.stream).not.toHaveBeenCalled();
  });

  it('says the server is busy when the same account already has Word files in the lane', async () => {
    const held = gate();
    onTestFinished(held.open);
    const { pool } = conversionChildInProcess(async (data) => {
      await held.opened;
      return convertDocxToHTMLWithoutImages(data);
    });
    for (let i = 0; i < 2; i++) {
      pool
        .runTask({ type: 'docx-html', data: HELD_DOCUMENT }, undefined, {
          kind: 'chat-docx',
          owner: String(OWNER),
        })
        .catch(() => {});
    }
    const { controller } = buildController();
    const res = buildRes();

    await sendWord(controller, res, CHAT_DOCUMENT);

    expect(writtenEvents(res)).toEqual([
      {
        event: 'error',
        data: { type: 'attachment_busy', message: BUSY_MESSAGE },
      },
    ]);
  });

  it('says the Word file could not be read when the child started it and it ran past the time limit', async () => {
    useFakeClock();
    const neverFinishes = gate();
    onTestFinished(neverFinishes.open);
    const { childTasks } = conversionChildInProcess(async (data) => {
      await neverFinishes.opened;
      return convertDocxToHTMLWithoutImages(data);
    });
    const { anthropic, controller } = buildController();
    const res = buildRes();

    const sent = sendWord(controller, res, CHAT_DOCUMENT);
    while (childTasks.mock.calls.length === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    await vi.advanceTimersByTimeAsync(CHAT_DOCX_RUN_LIMIT_MS);
    await sent;

    expect(writtenEvents(res)).toEqual([
      {
        event: 'error',
        data: { type: 'attachment_unreadable', message: UNREADABLE_MESSAGE },
      },
    ]);
    expect(anthropic.messages.stream).not.toHaveBeenCalled();
  });
});
