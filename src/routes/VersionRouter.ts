import express from 'express';
import VersionController from '../controllers/VersionController';
import VersionService from '../services/VersionService';
import { requireDirectLoopback } from './middleware/requireDirectLoopback';

const VersionRouter = () => {
  const controller = new VersionController(new VersionService());
  const router = express.Router();

  /**
   * @swagger
   * /api/version:
   *   get:
   *     summary: Get API version information
   *     description: Returns the running package version and the git SHA the
   *       process was built from. Used by the deploy workflow to verify that
   *       the new code is actually running (not a stale process).
   *     tags: [System]
   *     responses:
   *       200:
   *         description: Version information retrieved successfully
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 version:
   *                   type: string
   *                   example: "2.0.0"
   *                 sha:
   *                   type: string
   *                   description: Git SHA (full 40-char) the build was created from,
   *                     or "unknown" if GIT_SHA is unset in the runtime env.
   *                   example: "9be7cb9bbcd7..."
   */
  router.get('/api/version', (req, res) => controller.getVersionInfo(req, res));

  /**
   * @swagger
   * /api/version/uploads-in-progress:
   *   get:
   *     summary: Count the uploads this process is converting
   *     description: Read by the deploy script on the server itself, so the old
   *       process is not stopped in the middle of a conversion. Any request
   *       that comes through the public site gets a 404.
   *     tags: [System]
   *     responses:
   *       200:
   *         description: Uploads converting or waiting for a conversion slot
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 uploadsInProgress:
   *                   type: integer
   *                   example: 0
   *       404:
   *         description: The request did not come from the server itself
   */
  router.get(
    '/api/version/uploads-in-progress',
    requireDirectLoopback,
    (req, res) => controller.getUploadsInProgress(req, res)
  );

  return router;
};

export default VersionRouter;
