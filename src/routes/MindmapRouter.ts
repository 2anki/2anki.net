import express from 'express';
import multer from 'multer';

import { getDatabase } from '../data_layer';
import { MindmapRepository } from '../data_layer/MindmapRepository';
import { MindmapController } from '../controllers/MindmapController';
import { CreateMindmapUseCase } from '../usecases/mindmaps/CreateMindmapUseCase';
import { UpdateMindmapUseCase } from '../usecases/mindmaps/UpdateMindmapUseCase';
import { DeleteMindmapUseCase } from '../usecases/mindmaps/DeleteMindmapUseCase';
import { createMindmapStorageCleanup } from '../usecases/mindmaps/CleanUpMindmapStorageUseCase';
import { ListMindmapsUseCase } from '../usecases/mindmaps/ListMindmapsUseCase';
import { GetMindmapUseCase } from '../usecases/mindmaps/GetMindmapUseCase';
import {
  createExportMindmapUseCase,
  MindmapNotFoundError,
} from '../usecases/mindmaps/ExportMindmapUseCase';
import { UploadMindmapImageUseCase } from '../usecases/mindmaps/UploadMindmapImageUseCase';
import StorageHandler from '../lib/storage/StorageHandler';
import { multipartCountLimits } from '../lib/misc/multipartCountLimits';
import RequireAuthentication from './middleware/RequireAuthentication';
import { ownerRateLimit } from './middleware/ownerRateLimit';
import { requireUuidParam } from './middleware/requireUuidParam';

const ALLOWED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

const DECK_EXPORTS_PER_MINUTE = 10;
const IMAGE_UPLOADS_PER_MINUTE = 30;

const requireMapId = requireUuidParam('id', () => new MindmapNotFoundError());

const MindmapRouter = () => {
  const router = express.Router();
  const db = getDatabase();
  const repo = new MindmapRepository(db);
  const storage = new StorageHandler();

  const controller = new MindmapController(
    new CreateMindmapUseCase(repo),
    new UpdateMindmapUseCase(repo),
    new DeleteMindmapUseCase(repo, createMindmapStorageCleanup(db, storage)),
    new ListMindmapsUseCase(repo),
    new GetMindmapUseCase(repo, storage),
    createExportMindmapUseCase(db, repo, storage),
    new UploadMindmapImageUseCase(repo, storage),
    storage
  );

  const imageUpload = multer({
    storage: multer.memoryStorage(),
    fileFilter: (_req, file, cb) => {
      cb(null, ALLOWED_IMAGE_TYPES.has(file.mimetype));
    },
    limits: { fileSize: 5 * 1024 * 1024, ...multipartCountLimits(1) },
  });

  /**
   * @swagger
   * /api/mindmaps:
   *   get:
   *     summary: List the user's mind maps
   *     tags: [Mind maps]
   *     security:
   *       - cookieAuth: []
   *     responses:
   *       200:
   *         description: Maps and free-tier access block
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 maps:
   *                   type: array
   *                   items:
   *                     type: object
   *                 access:
   *                   type: object
   *                   properties:
   *                     hasUnlimited:
   *                       type: boolean
   *                     currentCount:
   *                       type: integer
   *                     freeMapLimit:
   *                       type: integer
   *                     maxNodesPerMap:
   *                       type: integer
   *       401:
   *         description: Not authenticated
   */
  router.get('/api/mindmaps', RequireAuthentication, (req, res) =>
    controller.list(req, res)
  );

  /**
   * @swagger
   * /api/mindmaps:
   *   post:
   *     summary: Create a new mind map
   *     tags: [Mind maps]
   *     security:
   *       - cookieAuth: []
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               title:
   *                 type: string
   *     responses:
   *       201:
   *         description: Map created
   *       401:
   *         description: Not authenticated
   *       402:
   *         description: Map limit for the user's plan reached
   */
  router.post('/api/mindmaps', RequireAuthentication, (req, res) =>
    controller.create(req, res)
  );

  /**
   * @swagger
   * /api/mindmaps/{id}:
   *   get:
   *     summary: Get a single mind map
   *     tags: [Mind maps]
   *     security:
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *           format: uuid
   *     responses:
   *       200:
   *         description: The mind map
   *       401:
   *         description: Not authenticated
   *       404:
   *         description: Not found
   */
  router.get(
    '/api/mindmaps/:id',
    RequireAuthentication,
    requireMapId,
    (req, res) => controller.getById(req, res)
  );

  /**
   * @swagger
   * /api/mindmaps/{id}:
   *   patch:
   *     summary: Update a mind map's title and/or graph
   *     tags: [Mind maps]
   *     security:
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *           format: uuid
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               title:
   *                 type: string
   *               data:
   *                 type: object
   *                 properties:
   *                   nodes:
   *                     type: array
   *                   edges:
   *                     type: array
   *     responses:
   *       200:
   *         description: Updated map
   *       401:
   *         description: Not authenticated
   *       402:
   *         description: Node limit for the user's plan reached
   *       404:
   *         description: Not found
   */
  router.patch(
    '/api/mindmaps/:id',
    RequireAuthentication,
    requireMapId,
    (req, res) => controller.update(req, res)
  );

  /**
   * @swagger
   * /api/mindmaps/{id}:
   *   delete:
   *     summary: Delete a mind map
   *     tags: [Mind maps]
   *     security:
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *           format: uuid
   *     responses:
   *       204:
   *         description: Deleted
   *       401:
   *         description: Not authenticated
   *       404:
   *         description: The id is not a uuid
   */
  router.delete(
    '/api/mindmaps/:id',
    RequireAuthentication,
    requireMapId,
    (req, res) => controller.remove(req, res)
  );

  /**
   * @swagger
   * /api/mindmaps/{id}/export:
   *   post:
   *     summary: Export a mind map as an Anki .apkg deck
   *     tags: [Mind maps]
   *     security:
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *           format: uuid
   *     requestBody:
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               deckName:
   *                 type: string
   *     responses:
   *       200:
   *         description: The .apkg file
   *         content:
   *           application/octet-stream:
   *             schema:
   *               type: string
   *               format: binary
   *       401:
   *         description: Not authenticated
   *       404:
   *         description: Not found
   */
  router.post(
    '/api/mindmaps/:id/export',
    RequireAuthentication,
    requireMapId,
    ownerRateLimit(DECK_EXPORTS_PER_MINUTE),
    (req, res) => controller.exportDeck(req, res)
  );

  /**
   * @swagger
   * /api/mindmaps/{id}/images:
   *   post:
   *     summary: Upload an image for a mind map node
   *     tags: [Mind maps]
   *     security:
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *           format: uuid
   *     requestBody:
   *       required: true
   *       content:
   *         multipart/form-data:
   *           schema:
   *             type: object
   *             properties:
   *               image:
   *                 type: string
   *                 format: binary
   *     responses:
   *       201:
   *         description: Image uploaded, returns url, width, height
   *       400:
   *         description: No image provided
   *       401:
   *         description: Not authenticated
   *       404:
   *         description: No mind map with this id belongs to the user
   *       413:
   *         description: File too large
   *       415:
   *         description: Unsupported image type
   *       429:
   *         description: Too many uploads this minute
   */
  router.post(
    '/api/mindmaps/:id/images',
    RequireAuthentication,
    requireMapId,
    ownerRateLimit(IMAGE_UPLOADS_PER_MINUTE),
    imageUpload.single('image'),
    (req, res) => controller.uploadImage(req, res)
  );

  /**
   * @swagger
   * /api/mindmaps/images/{userId}/{mapId}/{file}:
   *   get:
   *     summary: Serve or redirect to a mindmap image
   *     tags: [Mind maps]
   *     parameters:
   *       - in: path
   *         name: userId
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: mapId
   *         required: true
   *         schema:
   *           type: string
   *       - in: path
   *         name: file
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       302:
   *         description: Redirect to presigned URL
   *       410:
   *         description: Image no longer available
   */
  router.get(
    '/api/mindmaps/images/:userId/:mapId/:file',
    RequireAuthentication,
    (req, res) => controller.serveImage(req, res)
  );

  return router;
};

export default MindmapRouter;
