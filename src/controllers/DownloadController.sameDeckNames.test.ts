import { vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import type { Request, Response } from 'express';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

vi.mock('../services/events/eventsSinkInstance', () => ({
  getEventsSink: () => ({
    record: () => undefined,
    flushDurable: () => Promise.resolve(),
  }),
  resetEventsSinkForTesting: () => undefined,
}));

vi.mock('../lib/anki/CardGenerator', () => ({
  __esModule: true,
  default: class FakePythonCardGenerator {
    async runBatch(
      entries: { input: string; output: string }[]
    ): Promise<string[]> {
      return entries.map((entry) => {
        fs.copyFileSync(entry.input, entry.output);
        return entry.output;
      });
    }
  },
}));

import DownloadController from './DownloadController';
import type DownloadService from '../services/DownloadService';
import { pinConversionTaskInput } from '../lib/conversionTaskInput';
import CardOption from '../lib/parser/Settings/CardOption';
import Workspace from '../lib/parser/WorkSpace';
import type { UploadedFile } from '../lib/storage/types';
import { wordLayouts } from '../test/fakes/wordQuestionAnswerDocx';
import { runUploadGenerationInWorker } from '../usecases/uploads/worker';

const page = (title: string, question: string) =>
  strToU8(
    `<html><head><title>${title}</title></head><body><ul class="toggle"><li><details><summary>${question}</summary><p>Answer</p></details></li></ul></body></html>`
  );

function uploadedZip(entries: Record<string, Uint8Array>): UploadedFile {
  const buffer = Buffer.from(zipSync(entries));
  return {
    fieldname: 'file',
    originalname: 'course.zip',
    encoding: '7bit',
    mimetype: 'application/zip',
    size: buffer.length,
    destination: '',
    filename: 'stored-course.zip',
    path: '',
    key: 'key-course.zip',
    buffer,
    stream: null as never,
  };
}

async function bulkDownload(id: string): Promise<Record<string, string>> {
  const chunks: Buffer[] = [];
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      callback();
    },
  });
  const response = Object.assign(sink, {
    headersSent: false,
    locals: {},
    setHeader: () => undefined,
    status: () => sink,
    send: () => sink,
  });
  await new DownloadController({
    isValidKey: () => true,
  } as unknown as DownloadService).getBulkDownload(
    { params: { id }, cookies: {} } as unknown as Request,
    response as unknown as Response
  );
  const files = unzipSync(new Uint8Array(Buffer.concat(chunks)));
  return Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => [name, strFromU8(bytes)])
  );
}

describe('bulk download of a zip whose decks share a name', () => {
  const environment = { ...process.env };
  let workspaceBase: string;

  beforeEach(() => {
    workspaceBase = fs.mkdtempSync(path.join(os.tmpdir(), 'same-names-'));
    process.env.WORKSPACE_BASE = workspaceBase;
    process.env.MAX_PYTHON_WORKERS = '2';
    process.env.CONVERSION_WORKERS = '1';
    delete process.env.SKIP_CREATE_DECK;
  });

  afterEach(() => {
    process.env = { ...environment };
    fs.rmSync(workspaceBase, { recursive: true, force: true });
  });

  it('hands the user both decks, each with its own cards', async () => {
    const workspace = new Workspace(true, 'fs');
    const pinned = await pinConversionTaskInput({
      paying: false,
      files: [
        uploadedZip({
          'Biology.docx': new Uint8Array(
            wordLayouts.questionThenAnswerParagraphs() as Buffer
          ),
          'week1.html': page('Biology', 'Which page?'),
          'other.html': page('Other', 'Which other?'),
        }),
      ],
      settings: new CardOption(CardOption.LoadDefaultOptions()),
      workspace,
      enqueuedAt: 0,
      userId: null,
    });
    const result = await runUploadGenerationInWorker(pinned.task);
    await pinned.cleanup();
    const downloaded = await bulkDownload(workspace.id);

    expect(result).toMatchObject({ ok: true });
    expect(Object.keys(downloaded).sort()).toEqual([
      'Biology (2).apkg',
      'Biology.apkg',
      'Other.apkg',
    ]);
    const holding = (text: string) =>
      Object.values(downloaded).filter((deck) => deck.includes(text));
    expect(holding('Which page?')).toHaveLength(1);
    expect(holding('Which other?')).toHaveLength(1);
    expect(holding('Which bone forms the forehead?')).toHaveLength(1);
  });
});
