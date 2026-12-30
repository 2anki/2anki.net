import fs from 'node:fs';
import path from 'node:path';
import { Request, Response } from 'express';

import { buildContentDisposition } from '../lib/buildContentDisposition';
import { prefersHtml } from '../lib/http/prefersHtml';
import { DownloadExpiredPage } from '../ui/pages/DownloadExpiredPage';
import { track } from '../services/events/track';
import {
  findSelectionFile,
  type DeckSelectionFormat,
} from '../lib/download/deckSelectionFiles';
import { openDownload } from '../lib/download/spoolLedger';
import {
  DOWNLOAD_IDLE_MS,
  storedDownloadDeadlineMs,
  type DownloadTimeouts,
} from '../lib/download/downloadTimeouts';
import {
  MAX_SELECTED_DECKS,
  type BuildDeckSelectionUseCase,
} from '../usecases/downloads/BuildDeckSelectionUseCase';

const MAX_KEY_LENGTH = 512;

interface SelectionRequest {
  keys: string[];
  format: DeckSelectionFormat;
}

function parseSelectionRequest(body: unknown): SelectionRequest | null {
  const { keys, format } = (body ?? {}) as Record<string, unknown>;
  if (format !== 'zip' && format !== 'merged') return null;
  if (!Array.isArray(keys)) return null;
  if (keys.length === 0 || keys.length > MAX_SELECTED_DECKS) return null;
  const valid = keys.every(
    (key) =>
      typeof key === 'string' &&
      key.length <= MAX_KEY_LENGTH &&
      key.endsWith('.apkg')
  );
  if (!valid || new Set(keys).size !== keys.length) return null;
  return { keys: keys as string[], format };
}

function ownerOf(res: Response): string {
  return String(res.locals.owner);
}

function sendExpired(req: Request, res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Vary', 'Accept');
  if (prefersHtml(req)) {
    return res.status(404).send(DownloadExpiredPage());
  }
  return res.status(404).json({ message: 'Download link expired' });
}

class DeckSelectionController {
  private readonly idleMs: number;

  private readonly deadlineMs: (bytes: number) => number;

  constructor({
    idleMs = DOWNLOAD_IDLE_MS,
    deadlineMs = storedDownloadDeadlineMs,
  }: DownloadTimeouts = {}) {
    this.idleMs = idleMs;
    this.deadlineMs = deadlineMs;
  }

  async create(
    req: Request,
    res: Response,
    useCase: BuildDeckSelectionUseCase
  ) {
    const selection = parseSelectionRequest(req.body);
    if (selection == null) {
      return res.status(400).json({ code: 'invalid_selection' });
    }
    const outcome = await useCase.execute(
      ownerOf(res),
      selection.keys,
      selection.format
    );
    switch (outcome.kind) {
      case 'not_found':
        return res.status(404).json({ code: 'not_found' });
      case 'already_building':
        return res.status(409).json({ code: 'already_building' });
      case 'busy':
        return res.status(503).json({ code: 'busy' });
      case 'too_large':
        return res.status(413).json({
          code: 'too_large',
          limitBytes: outcome.limitBytes,
          bytes: outcome.bytes,
        });
      case 'nothing_to_download':
        return res
          .status(422)
          .json({ code: 'nothing_to_download', missing: outcome.missing });
      case 'ready':
        return res.json({
          token: outcome.token,
          filename: outcome.filename,
          included: outcome.included,
          missing: outcome.missing,
          bytes: outcome.bytes,
        });
    }
  }

  async download(req: Request, res: Response) {
    const owner = ownerOf(res);
    const found = await findSelectionFile(owner, String(req.params.token));
    if (found == null) {
      return sendExpired(req, res);
    }
    let handle: fs.promises.FileHandle;
    try {
      handle = await fs.promises.open(found.path, 'r');
    } catch {
      return sendExpired(req, res);
    }
    let size: number;
    try {
      size = (await handle.stat()).size;
    } catch {
      await handle.close();
      return sendExpired(req, res);
    }
    if (res.destroyed || res.closed) {
      await handle.close();
      return;
    }
    const closeDownload = openDownload(owner, path.basename(found.path), size);
    if (closeDownload == null) {
      await handle.close();
      return res.status(409).json({ code: 'download_in_progress' });
    }
    let file: fs.ReadStream | undefined;
    const deadline = setTimeout(() => {
      console.warn('Deck selection download ran out of time', { owner });
      res.destroy();
    }, this.deadlineMs(size));
    const finish = () => {
      clearTimeout(deadline);
      if (file == null) {
        void handle.close().catch(() => undefined);
      } else {
        file.destroy();
      }
      closeDownload();
    };
    res.on('close', () => {
      finish();
      if (res.writableFinished) {
        void fs.promises.rm(found.path, { force: true }).catch(() => undefined);
      }
    });
    try {
      file = handle.createReadStream();
      track('deck_downloaded', {
        userId: Number(owner),
        props: { selection: found.format, deck_count: found.deckCount },
      });
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader(
        'Content-Disposition',
        buildContentDisposition(found.downloadName)
      );
      res.setHeader('Content-Length', String(size));
      res.setTimeout(this.idleMs, () => {
        console.warn('Deck selection download stalled', { owner });
        res.destroy();
      });
      file.on('error', (error) => {
        console.error('Deck selection read failed', { name: error.name });
        res.destroy(error);
      });
      file.pipe(res);
    } catch (error) {
      finish();
      throw error;
    }
  }
}

export default DeckSelectionController;
