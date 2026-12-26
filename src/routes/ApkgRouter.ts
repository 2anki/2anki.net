import express from 'express';
import multer from 'multer';

import RequireAuthentication from './middleware/RequireAuthentication';
import RequireAllowedOrigin from './middleware/RequireAllowedOrigin';
import { printQuotaMiddleware } from './middleware/PrintQuotaMiddleware';
import { ipRateLimit } from './middleware/ipRateLimit';
import { ownerRateLimit } from './middleware/previewRenderLimit';
import { ownerRateLimit as ownerPerMinuteLimit } from './middleware/ownerRateLimit';
import { InMemoryRateLimiter } from '../lib/rateLimit/InMemoryRateLimiter';
import ApkgController from '../controllers/ApkgController';
import ApkgPreviewService from '../services/ApkgPreviewService/ApkgPreviewService';
import DownloadService from '../services/DownloadService';
import DownloadRepository from '../data_layer/DownloadRepository';
import JobRepository from '../data_layer/JobRepository';
import NotionRepository from '../data_layer/NotionRespository';
import BlocksCacheRepository from '../data_layer/BlocksCacheRepository';
import UsersRepository from '../data_layer/UsersRepository';
import { NotionService } from '../services/NotionService/NotionService';
import { getDatabase } from '../data_layer';
import { normalizeUploadFilenames } from './middleware/normalizeUploadFilenames';
import { logClientLeft } from './middleware/logClientLeft';
import { removeUnclaimedUploads } from './middleware/removeUnclaimedUploads';
import { ErrorEventRepository } from '../data_layer/ErrorEventRepository';
import { makeServerErrorRecorder } from './middleware/ErrorCaptureMiddleware';
import { writeFallbackError } from '../lib/errorFallback';
import { getRelease } from '../lib/release';
import { APKG_TOOL_MAX_UPLOAD_BYTES } from '../lib/upload/uploadSizeLimits';
import { multipartCountLimits } from '../lib/misc/multipartCountLimits';
import {
  DOWNLOAD_EDITED_APKG_PATH,
  routeJsonBody,
} from './middleware/jsonBodyLimits';

const APKG_BUILDS_PER_MINUTE = 10;

const ApkgRouter = () => {
  const database = getDatabase();
  const downloadService = new DownloadService(new DownloadRepository(database));
  const previewService = new ApkgPreviewService();
  const notionService = new NotionService(
    new NotionRepository(database),
    undefined,
    new BlocksCacheRepository(database)
  );
  const jobRepository = new JobRepository(database);
  const usersRepository = new UsersRepository(database);
  const controller = new ApkgController(
    downloadService,
    previewService,
    undefined,
    notionService,
    jobRepository,
    makeServerErrorRecorder(
      new ErrorEventRepository(database),
      writeFallbackError,
      getRelease()
    )
  );
  const router = express.Router();

  /**
   * @swagger
   * /api/apkg/{key}/meta:
   *   get:
   *     summary: Get .apkg preview metadata
   *     description: Returns the total card count and the list of decks (with card counts) for a user-owned .apkg upload.
   *     tags: [Apkg Preview]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: key
   *         required: true
   *         schema:
   *           type: string
   *         description: S3 object key of the upload
   *     responses:
   *       200:
   *         description: Preview metadata
   *       400:
   *         description: Not an .apkg upload
   *       401:
   *         description: Authentication required
   *       404:
   *         description: Upload not found
   */
  router.get('/api/apkg/:key/meta', RequireAuthentication, (req, res) =>
    controller.getMeta(req, res)
  );

  /**
   * @swagger
   * /api/apkg/{key}/cards:
   *   get:
   *     summary: Get a page of rendered .apkg cards
   *     description: Returns a paginated, server-rendered (sanitised HTML + note-type CSS) slice of the deck. Optionally filtered by deck id.
   *     tags: [Apkg Preview]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: key
   *         required: true
   *         schema:
   *           type: string
   *         description: S3 object key of the upload
   *       - in: query
   *         name: cursor
   *         schema:
   *           type: integer
   *         description: Zero-based index to resume from; omit for the first page.
   *       - in: query
   *         name: page_size
   *         schema:
   *           type: integer
   *         description: Number of cards per page (1–100, default 20).
   *       - in: query
   *         name: deck_id
   *         schema:
   *           type: integer
   *         description: Restrict to cards belonging to this deck id.
   *     responses:
   *       200:
   *         description: Rendered cards page
   *       400:
   *         description: Not an .apkg upload
   *       401:
   *         description: Authentication required
   *       404:
   *         description: Upload not found
   */
  router.get('/api/apkg/:key/cards', RequireAuthentication, (req, res) =>
    controller.getCards(req, res)
  );

  /**
   * @swagger
   * /api/apkg/{key}/media/{name}:
   *   get:
   *     summary: Serve a media file bundled inside an .apkg upload
   *     description: Streams bytes for the named file (by its original filename from the media manifest) with a best-effort Content-Type.
   *     tags: [Apkg Preview]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: key
   *         required: true
   *         schema:
   *           type: string
   *         description: S3 object key of the upload
   *       - in: path
   *         name: name
   *         required: true
   *         schema:
   *           type: string
   *         description: Original filename as referenced by the card content
   *     responses:
   *       200:
   *         description: File bytes
   *         content:
   *           application/octet-stream:
   *             schema:
   *               type: string
   *               format: binary
   *       401:
   *         description: Authentication required
   *       404:
   *         description: Media not found in archive
   */
  router.get('/api/apkg/:key/media/:name', RequireAuthentication, (req, res) =>
    controller.getMedia(req, res)
  );

  /**
   * @swagger
   * /api/apkg/{key}/download-edited:
   *   post:
   *     summary: Download an .apkg with user edits applied
   *     description: Re-packs the source .apkg with the provided edit set — text edits and card deletions — and returns the modified file for download.
   *     tags: [Apkg Preview]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: key
   *         required: true
   *         schema:
   *           type: string
   *         description: S3 object key of the upload
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [edits]
   *             properties:
   *               edits:
   *                 type: array
   *                 items:
   *                   type: object
   *                   required: [cardId]
   *                   properties:
   *                     cardId:
   *                       type: integer
   *                     fields:
   *                       type: array
   *                       maxItems: 2
   *                       description: Stored field values to write. The index must be a field the card's template shows for editing (see `editable` on /cards).
   *                       items:
   *                         type: object
   *                         required: [index, value]
   *                         properties:
   *                           index:
   *                             type: integer
   *                           value:
   *                             type: string
   *                     deleted:
   *                       type: boolean
   *     responses:
   *       200:
   *         description: Modified .apkg file
   *         content:
   *           application/octet-stream:
   *             schema:
   *               type: string
   *               format: binary
   *       400:
   *         description: Not an .apkg upload or invalid edits
   *       401:
   *         description: Authentication required
   *       404:
   *         description: Upload not found
   */
  router.post(
    DOWNLOAD_EDITED_APKG_PATH,
    RequireAuthentication,
    ownerPerMinuteLimit(APKG_BUILDS_PER_MINUTE),
    routeJsonBody('post', DOWNLOAD_EDITED_APKG_PATH),
    (req, res) => controller.downloadEdited(req, res)
  );

  const apkgUploadDir = process.env.UPLOAD_BASE ?? '/tmp';
  const importUpload = multer({
    dest: apkgUploadDir,
    limits: { fileSize: 100 * 1024 * 1024, ...multipartCountLimits(1) },
  });

  router.post(
    '/api/apkg/import',
    RequireAllowedOrigin,
    RequireAuthentication,
    ownerPerMinuteLimit(APKG_BUILDS_PER_MINUTE),
    removeUnclaimedUploads(apkgUploadDir),
    importUpload.single('file'),
    normalizeUploadFilenames,
    (req, res) => controller.importToNotion(req, res)
  );

  router.get(
    '/api/apkg/import/:jobId/status',
    RequireAuthentication,
    (req, res) => controller.getImportStatus(req, res)
  );

  const pdfUpload = multer({
    dest: apkgUploadDir,
    limits: {
      fileSize: APKG_TOOL_MAX_UPLOAD_BYTES,
      ...multipartCountLimits(1),
    },
  });

  router.post(
    '/api/apkg/pdf',
    logClientLeft,
    RequireAllowedOrigin,
    RequireAuthentication,
    printQuotaMiddleware(usersRepository),
    removeUnclaimedUploads(apkgUploadDir),
    pdfUpload.single('file'),
    normalizeUploadFilenames,
    (req, res) => controller.exportPdf(req, res)
  );

  const previewUpload = multer({
    dest: apkgUploadDir,
    limits: {
      fileSize: APKG_TOOL_MAX_UPLOAD_BYTES,
      ...multipartCountLimits(1),
    },
  });

  // Bound the free preview, since it launches a fresh Chrome per request
  // without spending the user's monthly print: per IP (ipRateLimit), per owner
  // (here), and a process-wide cap on concurrent Chrome renders (inside the
  // controller, held for the render's lifetime).
  const previewOwnerLimiter = new InMemoryRateLimiter({
    windowMs: 60_000,
    perKeyMax: 10,
    globalMax: 120,
  });

  // Free, un-metered preview of the first cards: no printQuotaMiddleware and
  // never increments print usage.
  router.post(
    '/api/apkg/pdf/preview',
    logClientLeft,
    RequireAllowedOrigin,
    RequireAuthentication,
    ipRateLimit(20),
    ownerRateLimit(previewOwnerLimiter),
    removeUnclaimedUploads(apkgUploadDir),
    previewUpload.single('file'),
    normalizeUploadFilenames,
    (req, res) => controller.previewPdf(req, res)
  );

  const csvUpload = multer({
    dest: apkgUploadDir,
    limits: {
      fileSize: APKG_TOOL_MAX_UPLOAD_BYTES,
      ...multipartCountLimits(1),
    },
  });

  // No RequireAuthentication: anonymous visitors get a capped export. This is
  // the landing page for "export anki deck to csv" search traffic, and a 401
  // after the file picker spent their intent for nothing. RequireAllowedOrigin
  // already populates res.locals, so the controller can still read the tier.
  // Bounded per IP: the export is open to anonymous visitors and now unzips
  // the upload before reading the deck.
  router.post(
    '/api/apkg/csv',
    logClientLeft,
    RequireAllowedOrigin,
    ipRateLimit(20),
    removeUnclaimedUploads(apkgUploadDir),
    csvUpload.single('file'),
    normalizeUploadFilenames,
    (req, res) => controller.exportCsv(req, res)
  );

  return router;
};

export default ApkgRouter;
