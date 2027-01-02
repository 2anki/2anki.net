import { vi, type Mock } from 'vitest';
import { Request, Response } from 'express';
import { strToU8, zipSync } from 'fflate';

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
import { conversionChildInProcess } from '../test/fakes/conversionChildInProcess';
import { wordDocumentWithText } from '../test/fakes/chatWordDocuments';
import {
  nestedDivs,
  pageNestedTooDeeply,
  pageOverHalfTheTagWork,
  pageOverTagWork,
  pageOverTagWorkInEndTags,
  pageUnderTagWork,
} from '../test/fakes/nestedHtml';
import { resetAiSpendClaims } from '../lib/claude/aiSpendGuard';
import { resetInflightReservations } from '../lib/claude/aiCredits/inflightReservations';
import { resetAiBudgetEdge } from '../test/fakes/aiBudgetEdge';
import { fakeAnthropicStreaming } from '../test/fakes/anthropicClient';
import {
  HtmlNestedTooDeeplyError,
  HtmlTooLargeToParseError,
} from '../lib/parser/htmlTooLargeToParse';

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const REFUSAL = {
  event: 'error',
  data: {
    type: 'attachment_nested_too_deeply',
    message:
      'An attached file is too large or has too many blocks nested inside each other to read. Attach a smaller or simpler version, or paste the text into the chat.',
  },
};

function attachment(
  originalname: string,
  mimetype: string,
  buffer: Buffer
): Express.Multer.File {
  return {
    fieldname: 'files',
    originalname,
    encoding: '7bit',
    mimetype,
    size: buffer.length,
    buffer,
    stream: null as never,
    destination: '',
    filename: '',
    path: '',
  };
}

function zipOf(html: string): Express.Multer.File {
  return attachment(
    'notes.zip',
    'application/zip',
    Buffer.from(zipSync({ 'notes.html': strToU8(html) }))
  );
}

function zipOfPages(pages: Record<string, string>): Express.Multer.File {
  const entries = Object.fromEntries(
    Object.entries(pages).map(([name, html]) => [name, strToU8(html)])
  );
  return attachment(
    'notes.zip',
    'application/zip',
    Buffer.from(zipSync(entries))
  );
}

async function send(...files: Express.Multer.File[]) {
  const { client, stream } = fakeAnthropicStreaming([
    { type: 'text', text: 'answer' },
  ]);
  const controller = new ChatController(
    new ChatUseCase(
      new InMemoryChatMessagesRepository(),
      new InMemoryConversationsRepository(),
      client
    )
  );
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn(),
    end: vi.fn(),
    locals: { owner: 42, chat_consent_at: new Date() },
  } as unknown as Response;
  await controller.sendMessage(
    { body: { content: 'Make cards' }, files } as unknown as Request,
    res
  );
  const events = ((res.write as Mock).mock.calls as [string][]).map(
    ([raw]) => ({
      event: /^event: (.+)$/m.exec(raw)?.[1],
      data: JSON.parse(/^data: (.+)$/m.exec(raw)?.[1] ?? 'null'),
    })
  );
  return { events, stream };
}

describe('ChatController.sendMessage attachment extraction', () => {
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

  it.each([
    attachment('notes.txt', 'text/plain', Buffer.alloc(0)),
    zipOfPages({}),
    zipOfPages({ 'notes.md': '    ' }),
  ])(
    'returns attachment_empty for $originalname without asking the model',
    async (file) => {
      const { events, stream } = await send(file);
      expect(events).toEqual([
        { event: 'error', data: { type: 'attachment_empty' } },
      ]);
      expect(stream).not.toHaveBeenCalled();
    }
  );

  it('says so for an HTML page inside a zip and asks nothing of Claude', async () => {
    const { events, stream } = await send(zipOf(pageNestedTooDeeply()));

    expect(events).toEqual([REFUSAL]);
    expect(stream).not.toHaveBeenCalled();
  });

  it('reads an HTML page with ordinary nesting inside a zip', async () => {
    const { events, stream } = await send(
      zipOf(nestedDivs(50, 'Mitochondria make ATP.'))
    );

    expect(stream.mock.calls[0][0].messages.at(-1).content).toContain(
      'Mitochondria make ATP.'
    );
    expect(events).toContainEqual(expect.objectContaining({ event: 'done' }));
  });

  it.each([
    ['start tags', pageOverTagWork()],
    ['end tags that close nothing', pageOverTagWorkInEndTags()],
  ])(
    'says so for an HTML page inside a zip whose %s pass the tag work limit',
    async (_label, html) => {
      const { events, stream } = await send(zipOf(html));

      expect(events).toEqual([REFUSAL]);
      expect(stream).not.toHaveBeenCalled();
    }
  );

  it('says so when the pages of one zip pass the tag work limit together', async () => {
    const { events, stream } = await send(
      zipOfPages({
        'one.html': pageOverHalfTheTagWork('First page.'),
        'two.html': pageOverHalfTheTagWork('Second page.'),
      })
    );

    expect(events).toEqual([REFUSAL]);
    expect(stream).not.toHaveBeenCalled();
  });

  it('says so when attachments of one message pass the tag work limit together', async () => {
    const { events, stream } = await send(
      zipOf(pageOverHalfTheTagWork('First page.')),
      zipOf(pageOverHalfTheTagWork('Second page.'))
    );

    expect(events).toEqual([REFUSAL]);
    expect(stream).not.toHaveBeenCalled();
  });

  it('reads one of those pages alone', async () => {
    const { stream } = await send(zipOf(pageOverHalfTheTagWork('First page.')));

    expect(stream.mock.calls[0][0].messages.at(-1).content).toContain(
      'First page.'
    );
  });

  it('reads a deep HTML page under the tag work limit inside a zip', async () => {
    const { events, stream } = await send(
      zipOf(pageUnderTagWork('Mitochondria make ATP.'))
    );

    expect(stream.mock.calls[0][0].messages.at(-1).content).toContain(
      'Mitochondria make ATP.'
    );
    expect(events).toContainEqual(expect.objectContaining({ event: 'done' }));
  });

  it.each([
    [
      'returns HTML over the tag work limit',
      () => Promise.resolve(pageOverTagWork()),
    ],
    [
      'returns HTML nested too deeply',
      () => Promise.resolve(pageNestedTooDeeply()),
    ],
    [
      'refuses the document itself',
      () => Promise.reject(new HtmlNestedTooDeeplyError()),
    ],
    [
      'refuses the document as too large to parse',
      () => Promise.reject(new HtmlTooLargeToParseError()),
    ],
  ])('says so for a Word file whose conversion %s', async (_label, convert) => {
    conversionChildInProcess(convert);

    const { events, stream } = await send(
      attachment('notes.docx', DOCX_MIME, wordDocumentWithText('Notes'))
    );

    expect(events).toEqual([REFUSAL]);
    expect(stream).not.toHaveBeenCalled();
  });
});
