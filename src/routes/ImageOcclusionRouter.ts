import express from 'express';
import multer from 'multer';
import RequireAuthentication, {
  OptionalAuthentication,
} from './middleware/RequireAuthentication';
import { removeUnclaimedUploads } from './middleware/removeUnclaimedUploads';
import { ipRateLimit } from './middleware/ipRateLimit';
import ImageOcclusionController from '../controllers/ImageOcclusionController';
import { IoDraftController } from '../controllers/IoDraftController';
import { PhotoToFlashcardsController } from '../controllers/PhotoToFlashcardsController';
import { CreateImageOcclusionDeckUseCase } from '../usecases/imageOcclusion/CreateImageOcclusionDeckUseCase';
import { buildPhotoToFlashcardsUseCase } from '../usecases/imageOcclusion/buildPhotoToFlashcardsUseCase';
import { IoDraftRepository } from '../data_layer/IoDraftRepository';
import NotionRepository from '../data_layer/NotionRespository';
import { getDatabase } from '../data_layer';
import StorageHandler from '../lib/storage/StorageHandler';
import { multipartCountLimits } from '../lib/misc/multipartCountLimits';
import { PHOTO_TO_DECK_PATH, routeJsonBody } from './middleware/jsonBodyLimits';

export const IMAGE_UPLOAD_DIR = '/tmp';
const OCCLUSION_DECKS_PER_MINUTE = 10;

const ImageOcclusionRouter = () => {
  const router = express.Router();
  const ALLOWED = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  const upload = multer({
    dest: IMAGE_UPLOAD_DIR,
    fileFilter: (_req, file, cb) => {
      cb(null, ALLOWED.includes(file.mimetype));
    },
    limits: { fileSize: 10 * 1024 * 1024, ...multipartCountLimits(20) },
  });
  const oc = new ImageOcclusionController(
    new CreateImageOcclusionDeckUseCase()
  );
  const dc = new IoDraftController(
    new IoDraftRepository(getDatabase()),
    new StorageHandler(),
    new NotionRepository(getDatabase())
  );
  const ptf = new PhotoToFlashcardsController(
    buildPhotoToFlashcardsUseCase(getDatabase())
  );

  /**
   * @swagger
   * /api/image-occlusion:
   *   post:
   *     summary: Generate an image occlusion Anki deck
   *     tags: [ImageOcclusion]
   *     requestBody:
   *       required: true
   *       content:
   *         multipart/form-data:
   *           schema:
   *             type: object
   *             properties:
   *               images:
   *                 type: array
   *                 items:
   *                   type: string
   *                   format: binary
   *     responses:
   *       200:
   *         description: Anki deck generated
   */
  // Open to guests, but the paying gate in the controller reads res.locals,
  // which only the auth middleware populates. Without it every download was
  // free-capped at 3 images, subscribers included (#4287).
  router.post(
    '/api/image-occlusion',
    ipRateLimit(OCCLUSION_DECKS_PER_MINUTE),
    OptionalAuthentication,
    removeUnclaimedUploads(IMAGE_UPLOAD_DIR),
    upload.array('images', 20),
    (req, res) => oc.create(req, res)
  );

  /**
   * @swagger
   * /api/image-occlusion/draft/image:
   *   post:
   *     summary: Upload an image for an occlusion draft
   *     tags: [ImageOcclusion]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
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
   *       200:
   *         description: Image uploaded, returns s3Key and presignedUrl
   *       401:
   *         description: Authentication required
   */
  router.post(
    '/api/image-occlusion/draft/image',
    RequireAuthentication,
    removeUnclaimedUploads(IMAGE_UPLOAD_DIR),
    upload.single('image'),
    (req, res) => dc.uploadImage(req, res)
  );

  /**
   * @swagger
   * /api/image-occlusion/draft:
   *   post:
   *     summary: Create a new occlusion draft
   *     tags: [ImageOcclusion]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     responses:
   *       201:
   *         description: Draft created, returns id
   *       401:
   *         description: Authentication required
   */
  router.post('/api/image-occlusion/draft', RequireAuthentication, (req, res) =>
    dc.create(req, res)
  );

  /**
   * @swagger
   * /api/image-occlusion/draft/{id}:
   *   put:
   *     summary: Update an occlusion draft
   *     tags: [ImageOcclusion]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Draft updated
   *       401:
   *         description: Authentication required
   */
  router.put(
    '/api/image-occlusion/draft/:id',
    RequireAuthentication,
    (req, res) => dc.update(req, res)
  );

  /**
   * @swagger
   * /api/image-occlusion/drafts:
   *   get:
   *     summary: List occlusion drafts for the authenticated user
   *     tags: [ImageOcclusion]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     responses:
   *       200:
   *         description: List of drafts
   *       401:
   *         description: Authentication required
   */
  router.get('/api/image-occlusion/drafts', RequireAuthentication, (req, res) =>
    dc.list(req, res)
  );

  /**
   * @swagger
   * /api/image-occlusion/draft/{id}:
   *   get:
   *     summary: Get a single occlusion draft
   *     tags: [ImageOcclusion]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Draft data with presigned image URLs
   *       401:
   *         description: Authentication required
   *       404:
   *         description: Draft not found
   */
  router.get(
    '/api/image-occlusion/draft/:id',
    RequireAuthentication,
    (req, res) => dc.get(req, res)
  );

  /**
   * @swagger
   * /api/image-occlusion/draft/{id}:
   *   delete:
   *     summary: Delete an occlusion draft and its S3 images
   *     tags: [ImageOcclusion]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Draft deleted
   *       401:
   *         description: Authentication required
   */
  router.delete(
    '/api/image-occlusion/draft/:id',
    RequireAuthentication,
    (req, res) => dc.remove(req, res)
  );

  /**
   * @swagger
   * /api/image-occlusion/photo-to-deck:
   *   post:
   *     summary: Generate an Anki deck from a photo via Claude Vision
   *     tags: [ImageOcclusion]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               imageBase64:
   *                 type: string
   *               mediaType:
   *                 type: string
   *               deckName:
   *                 type: string
   *               width:
   *                 type: number
   *               height:
   *                 type: number
   *               clarify:
   *                 type: string
   *                 enum: ['1']
   *                 description: The client can show options when the photo yields no cards
   *               choice:
   *                 type: string
   *                 description: Comma-separated option ids from a needs_choice response
   *               instruction:
   *                 type: string
   *                 maxLength: 500
   *               language:
   *                 type: string
   *                 description: Interface language (BCP-47) for the option text
   *     responses:
   *       200:
   *         description: Anki deck generated, or a needs_choice JSON body when clarify is set and the photo yields no cards
   *       400:
   *         description: Invalid input
   *       401:
   *         description: Authentication required
   *       403:
   *         description: Ankify access required
   *       409:
   *         description: The account's AI provider is not offered (code ai_provider_unavailable), or the person has not agreed to send photos to it (code consent_required); no model call was made
   *       413:
   *         description: Image too large
   *       503:
   *         description: The AI could not be reached (code ai_unavailable); try again
   */
  router.post(
    PHOTO_TO_DECK_PATH,
    RequireAuthentication,
    routeJsonBody('post', PHOTO_TO_DECK_PATH),
    (req, res) => ptf.create(req, res)
  );

  /**
   * @swagger
   * /api/image-occlusion/draft/notion-image:
   *   post:
   *     summary: Import images from Notion blocks into an occlusion draft
   *     tags: [ImageOcclusion]
   *     security:
   *       - bearerAuth: []
   *       - cookieAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               blockIds:
   *                 type: array
   *                 items:
   *                   type: string
   *     responses:
   *       200:
   *         description: Array of uploaded images with s3Key and presignedUrl
   *       400:
   *         description: Invalid blockIds
   *       401:
   *         description: Authentication required or Notion not connected
   */
  router.post(
    '/api/image-occlusion/draft/notion-image',
    RequireAuthentication,
    (req, res) => dc.importFromNotion(req, res)
  );

  return router;
};
export default ImageOcclusionRouter;
