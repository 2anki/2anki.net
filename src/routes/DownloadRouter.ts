import express from 'express';

import RequireAuthentication, {
  RequireAuthenticationOrLogin,
} from './middleware/RequireAuthentication';
import { downloadIdentityMiddleware } from './middleware/optionalAuthMiddleware';
import { ownerRateLimit } from './middleware/ownerRateLimit';
import DownloadController from '../controllers/DownloadController';
import DeckSelectionController from '../controllers/DeckSelectionController';
import { BuildDeckSelectionUseCase } from '../usecases/downloads/BuildDeckSelectionUseCase';
import DownloadService from '../services/DownloadService';
import DownloadRepository from '../data_layer/DownloadRepository';
import JobRepository from '../data_layer/JobRepository';
import StorageHandler from '../lib/storage/StorageHandler';
import { getDatabase } from '../data_layer';

export const SELECTIONS_PER_MINUTE = 6;

const DownloadRouter = () => {
  const database = getDatabase();
  const repository = new DownloadRepository(database);
  const jobRepository = new JobRepository(database);
  const service = new DownloadService(repository);
  const controller = new DownloadController(service, jobRepository);
  const selectionController = new DeckSelectionController();
  const router = express.Router();

  /**
   * @swagger
   * /api/download/selection:
   *   post:
   *     summary: Build one download from several of the user's decks
   *     description: Combines 1 to 20 of the signed-in user's stored decks into a .zip of separate .apkg files, or into one .apkg with each deck as a subdeck of 2anki. Returns a token for GET /api/download/selection/{token}. Decks that are no longer stored are listed under missing.
   *     tags: [Download]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [keys, format]
   *             properties:
   *               keys:
   *                 type: array
   *                 items:
   *                   type: string
   *                 minItems: 1
   *                 maxItems: 20
   *               format:
   *                 type: string
   *                 enum: [zip, merged]
   *     responses:
   *       200:
   *         description: The download is ready
   *       400:
   *         description: Not 1 to 20 distinct .apkg keys, or an unknown format
   *       401:
   *         description: Authentication required
   *       404:
   *         description: A key is not one of the user's decks
   *       409:
   *         description: The user already has a download being built
   *       413:
   *         description: The selected decks are larger than the format allows
   *       422:
   *         description: Too few of the selected decks are still stored
   *       429:
   *         description: More than 6 builds in a minute for this user
   *       503:
   *         description: Combining decks is busy or download space is full; try again shortly
   */
  router.post(
    '/api/download/selection',
    RequireAuthentication,
    ownerRateLimit(SELECTIONS_PER_MINUTE),
    (req, res) =>
      selectionController.create(
        req,
        res,
        new BuildDeckSelectionUseCase(service, new StorageHandler())
      )
  );

  /**
   * @swagger
   * /api/download/selection/{token}:
   *   get:
   *     summary: Download a built deck selection
   *     description: Sends the file POST /api/download/selection built, once, to the user who built it. Expires after an hour.
   *     tags: [Download]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: token
   *         required: true
   *         schema:
   *           type: string
   *           format: uuid
   *     responses:
   *       200:
   *         description: The .zip or .apkg
   *         content:
   *           application/octet-stream:
   *             schema:
   *               type: string
   *               format: binary
   *       401:
   *         description: Authentication required
   *       404:
   *         description: Expired, already downloaded, or not this user's
   */
  router.get(
    '/api/download/selection/:token',
    RequireAuthenticationOrLogin,
    (req, res) => selectionController.download(req, res)
  );

  /**
   * @swagger
   * /api/download/u/{key}:
   *   get:
   *     summary: Download user file
   *     description: Download a file uploaded by the authenticated user using the file key
   *     tags: [Download]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: key
   *         required: true
   *         schema:
   *           type: string
   *         description: Unique file key for the upload
   *     responses:
   *       200:
   *         description: File download successful
   *         content:
   *           application/octet-stream:
   *             schema:
   *               type: string
   *               format: binary
   *       401:
   *         description: Authentication required
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/Error'
   *       404:
   *         description: File not found
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/Error'
   */
  router.get(
    '/api/download/u/:key',
    RequireAuthenticationOrLogin,
    (req, res) => {
      const storage = new StorageHandler();
      return controller.getFile(req, res, storage);
    }
  );

  /**
   * @swagger
   * /api/download/recover/{token}:
   *   get:
   *     summary: Recover an anonymous deck
   *     description: Returns the deck an anonymous upload stored for a day, so a visitor whose upload response dropped can fetch it again. Matched to the anon_id cookie and the per-upload recovery token the client sent with the upload.
   *     tags: [Download]
   *     parameters:
   *       - in: path
   *         name: token
   *         required: true
   *         schema:
   *           type: string
   *           format: uuid
   *         description: Recovery token sent as X-Recovery-Token with the upload
   *     responses:
   *       200:
   *         description: Deck found
   *         content:
   *           application/octet-stream:
   *             schema:
   *               type: string
   *               format: binary
   *       400:
   *         description: Token is not a UUID
   *       404:
   *         description: No deck stored for this visitor and token
   *       503:
   *         description: Storage is busy
   */
  router.get('/api/download/recover/:token', (req, res) => {
    const storage = new StorageHandler();
    return controller.getAnonymousRecovery(req, res, storage);
  });

  /**
   * @swagger
   * /download/{id}:
   *   get:
   *     summary: Get download page
   *     description: Display the download page for a converted file
   *     tags: [Download]
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *         description: Download ID
   *     responses:
   *       200:
   *         description: Download page rendered successfully
   *         content:
   *           text/html:
   *             schema:
   *               type: string
   *       404:
   *         description: Download not found
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/Error'
   */
  router.get('/download/:id', (req, res) => {
    return controller.getDownloadPage(req, res);
  });

  /**
   * @swagger
   * /download/{id}/bulk:
   *   get:
   *     summary: Bulk download
   *     description: Download multiple files as a bulk package (ZIP)
   *     tags: [Download]
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *         description: Download ID for bulk package
   *     responses:
   *       200:
   *         description: Bulk download successful
   *         content:
   *           application/zip:
   *             schema:
   *               type: string
   *               format: binary
   *       404:
   *         description: Download package not found
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/Error'
   */
  router.get('/download/:id/bulk', downloadIdentityMiddleware, (req, res) => {
    return controller.getBulkDownload(req, res);
  });

  /**
   * @swagger
   * /download/{id}/{filename}:
   *   get:
   *     summary: Download specific file
   *     description: Download a specific file by ID and filename
   *     tags: [Download]
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *         description: Download ID
   *       - in: path
   *         name: filename
   *         required: true
   *         schema:
   *           type: string
   *         description: Filename to download
   *     responses:
   *       200:
   *         description: File download successful
   *         content:
   *           application/octet-stream:
   *             schema:
   *               type: string
   *               format: binary
   *       404:
   *         description: File not found
   *         content:
   *           application/json:
   *             schema:
   *               $ref: '#/components/schemas/Error'
   */
  router.get(
    '/download/:id/:filename',
    downloadIdentityMiddleware,
    (req, res) => {
      return controller.getLocalFile(req, res);
    }
  );

  return router;
};

export default DownloadRouter;
