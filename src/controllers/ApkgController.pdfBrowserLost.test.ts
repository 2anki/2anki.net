import { vi, type Mock } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response } from 'express';
import puppeteer from 'puppeteer';

vi.mock('../services/events/track', () => ({ track: vi.fn() }));

vi.mock('puppeteer', () => {
  class TimeoutError extends Error {}
  class ProtocolError extends Error {}
  return {
    __esModule: true,
    default: { launch: vi.fn() },
    TimeoutError,
    ProtocolError,
  };
});

import ApkgController from './ApkgController';
import ApkgPreviewService from '../services/ApkgPreviewService/ApkgPreviewService';
import type DownloadService from '../services/DownloadService';
import {
  PDF_RENDERER_LOST_MESSAGE,
  PDF_TOO_BIG_MESSAGE,
} from '../services/PdfRenderService';
import { track } from '../services/events/track';
import { buildTinyApkg } from '../test/fixtures/apkg/buildTinyApkg';

const launchMock = puppeteer.launch as unknown as Mock;
const trackMock = track as unknown as Mock;

const RENDERER_LOST_BODY = {
  message: PDF_RENDERER_LOST_MESSAGE,
  code: 'renderer_lost',
};

function detachedFrame(): Error {
  return new Error("Attempted to use detached Frame 'F00D'.");
}

function stubBrowser(goto: Mock, pdf?: Mock) {
  const page = {
    setRequestInterception: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
    goto,
    waitForFunction: vi.fn().mockResolvedValue(true),
    emulateMediaType: vi.fn().mockResolvedValue(undefined),
    evaluate: vi.fn().mockResolvedValue(undefined),
    setViewport: vi.fn().mockResolvedValue(undefined),
    screenshot: vi.fn().mockResolvedValue(new Uint8Array([137, 80, 78, 71])),
    pdf: pdf ?? vi.fn().mockResolvedValue(new Uint8Array([37, 80, 68, 70])),
  };
  return {
    newPage: vi.fn().mockResolvedValue(page),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

const deadBrowser = () =>
  stubBrowser(vi.fn().mockRejectedValue(detachedFrame()));
const healthyBrowser = () => stubBrowser(vi.fn().mockResolvedValue(null));

async function uploadedDeckRequest(): Promise<Request> {
  const filePath = path.join(os.tmpdir(), `pdf-lost-${randomUUID()}.apkg`);
  await fs.writeFile(filePath, buildTinyApkg());
  return {
    params: {},
    query: {},
    body: {},
    file: { originalname: 'deck.apkg', path: filePath },
  } as unknown as Request;
}

function response(locals: Record<string, unknown> = { owner: 1 }) {
  const res = {
    locals,
    statusCode: 200,
    status: vi.fn(),
    json: vi.fn(),
    send: vi.fn(),
    setHeader: vi.fn(),
  };
  res.status.mockImplementation((code: number) => {
    res.statusCode = code;
    return res;
  });
  return res;
}

function controller(recordServerError: Mock) {
  return new ApkgController(
    {} as DownloadService,
    new ApkgPreviewService(),
    undefined,
    undefined,
    undefined,
    recordServerError
  );
}

describe('PDF preview and print when Chrome is gone before the page loads', () => {
  beforeEach(() => {
    launchMock.mockReset();
    trackMock.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the preview on a fresh browser after a detached frame', async () => {
    const dead = deadBrowser();
    launchMock
      .mockResolvedValueOnce(dead)
      .mockResolvedValueOnce(healthyBrowser());
    const res = response();
    const recordServerError = vi.fn();

    await controller(recordServerError).previewPdf(
      await uploadedDeckRequest(),
      res as unknown as Response
    );

    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        image: expect.stringMatching(/^data:image\/png;base64,/),
      })
    );
    expect(launchMock).toHaveBeenCalledTimes(2);
    expect(dead.close).toHaveBeenCalledTimes(1);
    expect(recordServerError).not.toHaveBeenCalled();
  });

  it('answers the preview with the try-again copy when the retry loses its browser too', async () => {
    launchMock
      .mockResolvedValueOnce(deadBrowser())
      .mockResolvedValueOnce(deadBrowser());
    const res = response();
    const recordServerError = vi.fn();

    await controller(recordServerError).previewPdf(
      await uploadedDeckRequest(),
      res as unknown as Response
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(RENDERER_LOST_BODY);
    expect(launchMock).toHaveBeenCalledTimes(2);
    expect(recordServerError).not.toHaveBeenCalled();
    expect(trackMock).not.toHaveBeenCalledWith(
      'pdf_export_failed',
      expect.anything()
    );
  });

  it.each([
    ['a free user', { owner: 1 }],
    ['a subscriber', { owner: 1, subscriber: true }],
    ['a lifetime user', { owner: 1, patreon: true }],
  ])(
    'prints the PDF for %s on a fresh browser after a detached frame',
    async (_label, locals) => {
      launchMock
        .mockResolvedValueOnce(deadBrowser())
        .mockResolvedValueOnce(healthyBrowser());
      const res = response(locals);

      await controller(vi.fn()).exportPdf(
        await uploadedDeckRequest(),
        res as unknown as Response
      );

      expect(res.status).not.toHaveBeenCalled();
      expect(res.send).toHaveBeenCalledWith(Buffer.from([37, 80, 68, 70]));
      expect(launchMock).toHaveBeenCalledTimes(2);
    }
  );

  it.each([
    ['a free user', { owner: 1 }],
    ['a subscriber', { owner: 1, subscriber: true }],
  ])(
    'answers the print for %s with the try-again copy when the retry loses its browser too',
    async (_label, locals) => {
      launchMock
        .mockResolvedValueOnce(deadBrowser())
        .mockResolvedValueOnce(deadBrowser());
      const res = response(locals);
      const recordServerError = vi.fn();

      await controller(recordServerError).exportPdf(
        await uploadedDeckRequest(),
        res as unknown as Response
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(RENDERER_LOST_BODY);
      expect(recordServerError).not.toHaveBeenCalled();
      expect(trackMock).toHaveBeenCalledWith('pdf_export_failed', {
        userId: 1,
        props: { reason: 'renderer_lost', card_count_bucket: '1-100' },
      });
    }
  );

  it.each([
    ['a free user', { owner: 1 }],
    ['a subscriber', { owner: 1, subscriber: true }],
  ])(
    'keeps the too big copy for %s when Chrome crashes while printing',
    async (_label, locals) => {
      launchMock.mockResolvedValueOnce(
        stubBrowser(
          vi.fn().mockResolvedValue(null),
          vi.fn().mockRejectedValue(new Error('Page crashed!'))
        )
      );
      const res = response(locals);

      await controller(vi.fn()).exportPdf(
        await uploadedDeckRequest(),
        res as unknown as Response
      );

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ message: PDF_TOO_BIG_MESSAGE });
      expect(launchMock).toHaveBeenCalledTimes(1);
      expect(trackMock).toHaveBeenCalledWith('pdf_export_failed', {
        userId: 1,
        props: { reason: 'render_crashed', card_count_bucket: '1-100' },
      });
    }
  );
});
