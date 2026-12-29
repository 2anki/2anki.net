import { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { once } from 'node:events';
import StorageHandler, {
  type StoredObjectStream,
} from '../lib/storage/StorageHandler';
import DownloadService from '../services/DownloadService';
import { canAccess } from '../lib/misc/canAccess';
import { DownloadPage } from '../ui/pages/DownloadPage';
import { DownloadExpiredPage } from '../ui/pages/DownloadExpiredPage';
import { prefersHtml } from '../lib/http/prefersHtml';
import { buildContentDisposition } from '../lib/buildContentDisposition';
import { getSafeFilename } from '../lib/getSafeFilename';
import { formatDeckName } from '../lib/formatDeckName';
import JobRepository from '../data_layer/JobRepository';
import { track } from '../services/events/track';
import { analyticsAnonId } from '../lib/http/consentRegion';
import { createZipArchive } from '../lib/archiver/createZipArchive';
import { isRecoveryToken } from '../lib/upload/anonymousRecovery';
import { errorName } from '../lib/log/errorName';

export interface DownloadFileViewModel {
  originalName: string;
  displayName: string;
  sizeBytes: number;
}

export interface DownloadPageViewModel {
  id: string;
  sourceTitle: string | null;
  files: DownloadFileViewModel[];
  totalSizeBytes: number;
}

const WORKSPACE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SPOOL_DIR_NAME = 'download-spool';

const STORAGE_BUSY_MESSAGE =
  'Storage is busy right now. Try the download again in a moment.';

function isValidWorkspaceId(id: string): boolean {
  return WORKSPACE_ID_PATTERN.test(id);
}

const withApkgExtension = (name: string): string =>
  name.endsWith('.apkg') ? name : `${name}.apkg`;

const downloadFilename = (key: string, dbName: string | null): string =>
  withApkgExtension(dbName ? getSafeFilename(dbName) : key);

function resolveDownloadIdentity(
  req: Request,
  res: Response
): { userId: number | null; anonymousId: string | null } {
  const owner = res.locals?.owner as unknown;
  const userId =
    typeof owner === 'number'
      ? owner
      : typeof owner === 'string' && Number.isFinite(Number(owner))
        ? Number(owner)
        : null;
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const anonId = cookies?.anon_id;
  const anonymousId =
    typeof anonId === 'string' && anonId.length > 0 ? anonId : null;
  return { userId, anonymousId };
}

const STALE_SPOOL_MS = 60 * 60 * 1000;

const DOWNLOAD_IDLE_MS = 60_000;
const DEADLINE_BASE_MS = 60_000;
const SLOWEST_BYTES_PER_SECOND = 16 * 1024;

export function storedDownloadDeadlineMs(bytes: number): number {
  return DEADLINE_BASE_MS + (bytes * 1000) / SLOWEST_BYTES_PER_SECOND;
}

interface DownloadTimeouts {
  idleMs?: number;
  deadlineMs?: (bytes: number) => number;
}

class DownloadDeadlineError extends Error {
  constructor() {
    super('The download ran out of time.');
    this.name = 'DownloadDeadlineError';
  }
}

// A spool file outlives its download only when the process died mid-serve.
// Pruning by age on the next download keeps the dir self-contained; a file
// still being served survives its own unlink through the open descriptor.
async function pruneStaleSpoolFiles(spoolDir: string): Promise<void> {
  try {
    const cutoff = Date.now() - STALE_SPOOL_MS;
    const names = await fs.promises.readdir(spoolDir);
    await Promise.all(
      names.map(async (name) => {
        const filePath = path.join(spoolDir, name);
        const { mtimeMs } = await fs.promises.stat(filePath);
        if (mtimeMs < cutoff) {
          await fs.promises.rm(filePath, { force: true });
        }
      })
    );
  } catch {
    // Pruning is opportunistic; the download itself never waits on it.
  }
}

function fsFailure(error: unknown): { name: string; code: string | null } {
  const code = (error as { code?: unknown })?.code;
  return {
    name: errorName(error),
    code: typeof code === 'string' ? code : null,
  };
}

function isDeckFilename(filename: string): boolean {
  return filename.endsWith('.apkg') && path.basename(filename) === filename;
}

function isRegularFile(filePath: string): boolean {
  try {
    return fs.lstatSync(filePath, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

class DownloadController {
  private readonly idleMs: number;

  private readonly deadlineMs: (bytes: number) => number;

  constructor(
    private readonly service: DownloadService,
    private readonly jobRepository?: JobRepository,
    {
      idleMs = DOWNLOAD_IDLE_MS,
      deadlineMs = storedDownloadDeadlineMs,
    }: DownloadTimeouts = {}
  ) {
    this.idleMs = idleMs;
    this.deadlineMs = deadlineMs;
  }

  async getFile(req: Request, res: Response, storage: StorageHandler) {
    const { key } = req.params;

    if (!this.service.isValidKey(key)) {
      return res.status(400).send();
    }

    const { owner } = res.locals;
    try {
      const stored = await this.service.getFileStream(owner, key, storage);
      if (stored) {
        const dbName = await this.service.getFilename(owner, key);
        const filename = downloadFilename(key, dbName);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', buildContentDisposition(filename));
        await this.serveStoredObject(stored, res, owner);
        return;
      }
      console.info('Download link expired', { owner });
      this.sendExpiredResponse(req, res);
    } catch (error) {
      if (this.service.isMissingDownloadError(error)) {
        res.redirect('/downloads');
        return;
      }
      if (this.service.isTransientStorageError(error)) {
        console.info('Download storage transient error', {
          owner,
          name: (error as { name?: string })?.name,
        });
        res.status(503).send(STORAGE_BUSY_MESSAGE);
        return;
      }
      console.error('Download failed', fsFailure(error));
      this.sendExpiredResponse(req, res);
    }
  }

  private sendExpiredResponse(req: Request, res: Response) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Accept');
    if (prefersHtml(req)) {
      res.status(404).send(DownloadExpiredPage());
      return;
    }
    res.status(404).json({ message: 'Download link expired' });
  }

  // Serves the copy an anonymous sync upload left behind (#4651). Both the
  // anon_id cookie and the per-upload token have to match, and neither is
  // logged: the spool logs carry no owner for this path.
  async getAnonymousRecovery(
    req: Request,
    res: Response,
    storage: StorageHandler
  ) {
    const { token } = req.params;
    if (!isRecoveryToken(token)) {
      return res.status(400).send();
    }
    const { anonymousId } = resolveDownloadIdentity(req, res);
    if (anonymousId == null) {
      return res.status(404).send();
    }
    try {
      const stored = await this.service.getAnonymousRecoveryStream(
        anonymousId,
        token,
        storage
      );
      if (stored == null) {
        return res.status(404).send();
      }
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'private, no-store');
      await this.serveStoredObject(stored, res, null);
    } catch (error) {
      if (this.service.isMissingDownloadError(error)) {
        return res.status(404).send();
      }
      if (this.service.isTransientStorageError(error)) {
        return res.status(503).send(STORAGE_BUSY_MESSAGE);
      }
      console.error('Anonymous recovery download failed', {
        name: (error as { name?: string })?.name,
      });
      return res.status(404).send();
    }
  }

  // The object is spooled to disk at storage speed and served from the file.
  // Piping storage straight to the client let a slow reader (30 KB/s on a
  // 76 MB deck, 2026-09-28) hold the storage socket idle until the upstream
  // dropped it mid-object, truncating every attempt (#4561). A client that
  // gives up at any point stops the pull and drops the spool (#4544), and
  // only the spool file, never the whole object, sits on the box. Files an
  // earlier process left behind are pruned on the next download, so the spool
  // dir never relies on another sweeper; an unlinked file stays readable
  // through its open descriptor, so pruning cannot cut a slow download short.
  // Each download still has a deadline, a minute plus the deck at 16 KiB/s
  // (room for that 30 KB/s reader), and a minute's idle limit once sending,
  // so a stalled client or storage read cannot hold the spool open forever.
  private async serveStoredObject(
    stored: StoredObjectStream,
    res: Response,
    owner: unknown
  ) {
    const { body } = stored;
    if (res.destroyed || res.closed) {
      body.destroy();
      console.info('Download abandoned before spooling', { owner });
      return;
    }
    const spoolDir = path.join(process.env.WORKSPACE_BASE!, SPOOL_DIR_NAME);
    const spoolPath = path.join(spoolDir, `${randomUUID()}.apkg`);
    const discardSpool = () =>
      fs.promises.rm(spoolPath, { force: true }).catch(() => undefined);
    let clientGone = false;
    let released = false;
    let idleArmed = false;
    let file: fs.ReadStream | undefined;
    const startedAt = Date.now();
    let deadline: NodeJS.Timeout | undefined;
    const release = (reason?: Error) => {
      if (released) {
        return;
      }
      released = true;
      clearTimeout(deadline);
      if (idleArmed) {
        res.setTimeout(0);
      }
      if (!body.destroyed) {
        body.destroy(reason);
      }
      if (file && !file.destroyed) {
        file.destroy();
      }
      void discardSpool();
    };
    const armDeadline = (bytes: number) => {
      clearTimeout(deadline);
      const remainingMs = startedAt + this.deadlineMs(bytes) - Date.now();
      deadline = setTimeout(
        () => {
          const sending = file != null;
          console.warn('Download ran out of time', {
            owner,
            phase: sending ? 'sending' : 'spooling',
          });
          release(new DownloadDeadlineError());
          if (sending) {
            res.destroy();
          }
        },
        Math.max(0, remainingMs)
      );
    };
    res.on('close', () => {
      clientGone = true;
      release();
    });
    armDeadline(stored.contentLength ?? 0);
    try {
      await fs.promises.mkdir(spoolDir, { recursive: true });
      void pruneStaleSpoolFiles(spoolDir);
      await pipeline(body, fs.createWriteStream(spoolPath, { flags: 'wx' }));
    } catch (error) {
      release();
      await discardSpool();
      if (clientGone) {
        console.info('Download abandoned while spooling', { owner });
        return;
      }
      console.error('Download spool failed', {
        owner,
        name: (error as { name?: string })?.name,
      });
      res.status(503).send(STORAGE_BUSY_MESSAGE);
      return;
    }
    const stoppedBeforeSending = async (): Promise<boolean> => {
      if (!released) {
        return false;
      }
      await discardSpool();
      if (!clientGone && !res.headersSent) {
        res.status(503).send(STORAGE_BUSY_MESSAGE);
      }
      return true;
    };
    if (await stoppedBeforeSending()) {
      return;
    }

    const spooled = await fs.promises.stat(spoolPath).catch((error) => {
      if (released) {
        return null;
      }
      throw error;
    });
    if ((await stoppedBeforeSending()) || spooled == null) {
      return;
    }
    const { size } = spooled;
    console.info('Download spooled', {
      owner,
      bytes: size,
      spoolMs: Date.now() - startedAt,
    });
    if (!res.headersSent) {
      res.setHeader('Content-Length', String(size));
    }
    file = fs.createReadStream(spoolPath);
    armDeadline(size);
    idleArmed = true;
    res.setTimeout(this.idleMs, () => {
      console.warn('Download stalled', { owner });
      release();
      res.destroy();
    });
    file.on('error', (error) => {
      console.error('Download spool read failed', {
        owner,
        name: (error as { name?: string })?.name,
      });
      res.destroy(error);
    });
    file.pipe(res);
  }

  async getDownloadPage(req: Request, res: Response) {
    const { id } = req.params;
    if (!isValidWorkspaceId(id)) {
      return res.status(404).end();
    }
    const workspaceBase = process.env.WORKSPACE_BASE!;
    const workspace = path.join(workspaceBase, id);

    if (
      !fs.existsSync(workspace) ||
      !canAccess(workspace, workspaceBase) ||
      !fs.statSync(workspace).isDirectory()
    ) {
      return res.status(404).end();
    }

    try {
      const allFiles = await fs.promises.readdir(workspace);
      const apkgFiles = allFiles.filter((f) => f.endsWith('.apkg'));

      const sourceTitle = await this.resolveSourceTitle(id);

      const fileViewModels = await Promise.all(
        apkgFiles.map(async (filename) => {
          const filePath = path.join(workspace, filename);
          const stat = await fs.promises.stat(filePath);
          return {
            originalName: filename,
            displayName: formatDeckName(filename),
            sizeBytes: stat.size,
          };
        })
      );

      const totalSizeBytes = fileViewModels.reduce(
        (sum, f) => sum + f.sizeBytes,
        0
      );

      const viewModel: DownloadPageViewModel = {
        id,
        sourceTitle,
        files: fileViewModels,
        totalSizeBytes,
      };

      const page = DownloadPage(viewModel);
      res.send(page);
    } catch (err) {
      console.error('Download page read failed', fsFailure(err));
      res.status(500).send('Error reading directory');
    }
  }

  private async resolveSourceTitle(id: string): Promise<string | null> {
    if (this.jobRepository == null) {
      return null;
    }
    try {
      const job = await this.jobRepository.findJobByObjectId(id);
      return job?.title ?? null;
    } catch {
      return null;
    }
  }

  getLocalFile(req: Request, res: Response) {
    const { id, filename } = req.params;
    if (!isValidWorkspaceId(id) || !isDeckFilename(filename)) {
      return res.status(404).end();
    }
    const workspaceBase = process.env.WORKSPACE_BASE!;
    const workspace = path.join(workspaceBase, id);
    const filePath = path.join(workspace, filename);

    if (!canAccess(filePath, workspace) || !isRegularFile(filePath)) {
      return res.status(404).end();
    }
    const identity = resolveDownloadIdentity(req, res);
    track('deck_downloaded', {
      userId: identity.userId,
      anonymousId: analyticsAnonId(req, identity.anonymousId),
      props: { bulk: false },
    });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', buildContentDisposition(filename));
    return res.sendFile(filePath);
  }

  async getBulkDownload(req: Request, res: Response) {
    const { id } = req.params;
    if (!isValidWorkspaceId(id)) {
      return res.status(404).end();
    }
    const workspaceBase = process.env.WORKSPACE_BASE!;
    const workspace = path.join(workspaceBase, id);

    if (
      !fs.existsSync(workspace) ||
      !canAccess(workspace, workspaceBase) ||
      !fs.statSync(workspace).isDirectory()
    ) {
      return res.status(404).end();
    }

    try {
      const allFiles = await fs.promises.readdir(workspace);
      const ankiFiles = allFiles.filter((file) => file.endsWith('.apkg'));

      if (ankiFiles.length === 0) {
        return res.status(404).send('No Anki deck files found');
      }

      const archive = createZipArchive({ zlib: { level: 9 } });
      let archiveStopped = false;
      const stopArchive = () => {
        if (archiveStopped) {
          return;
        }
        archiveStopped = true;
        archive.unpipe(res);
        archive.abort();
        archive.resume();
      };

      archive.on('error', (err) => {
        console.error('Archive error', fsFailure(err));
        stopArchive();
        if (res.headersSent) {
          res.destroy(err);
          return;
        }
        res.status(500).send('Error creating bulk download');
      });

      res.on('close', () => {
        if (res.writableFinished || archiveStopped) {
          return;
        }
        console.info('Bulk download abandoned');
        stopArchive();
      });

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader(
        'Content-Disposition',
        buildContentDisposition(`anki-decks-${id}.zip`)
      );

      const identity = resolveDownloadIdentity(req, res);
      track('deck_downloaded', {
        userId: identity.userId,
        anonymousId: analyticsAnonId(req, identity.anonymousId),
        props: { bulk: true, file_count: ankiFiles.length },
      });

      archive.pipe(res);
      ankiFiles.forEach((file) => {
        const filePath = path.join(workspace, file);
        if (fs.existsSync(filePath)) {
          archive.file(filePath, { name: file });
        }
      });

      await Promise.race([archive.finalize(), once(res, 'close')]);
    } catch (err) {
      console.error('Bulk download failed', fsFailure(err));
      if (!res.headersSent) {
        res.status(500).send('Error creating bulk download');
      }
    }
  }
}

export default DownloadController;
