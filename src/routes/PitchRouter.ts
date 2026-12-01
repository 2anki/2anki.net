import express from 'express';
import RequireAuthentication from './middleware/RequireAuthentication';
import PitchDismissalsRepository from '../data_layer/PitchDismissalsRepository';
import { DismissPitchUseCase } from '../usecases/pitches/DismissPitchUseCase';
import { ShouldShowProducerPromptUseCase } from '../usecases/pitches/ShouldShowProducerPromptUseCase';
import { PitchController } from '../controllers/PitchController';
import { getDatabase } from '../data_layer';

const PitchRouter = () => {
  const router = express.Router();
  const database = getDatabase();
  const dismissalRepo = new PitchDismissalsRepository(database);
  const dismissUseCase = new DismissPitchUseCase(dismissalRepo);
  const shouldShowUseCase = new ShouldShowProducerPromptUseCase(dismissalRepo);
  const controller = new PitchController(dismissUseCase, shouldShowUseCase);

  /**
   * @swagger
   * /api/pitches/dismiss:
   *   post:
   *     summary: Dismiss an Auto Sync pitch placement
   *     tags: [Pitches]
   *     security:
   *       - cookieAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [placement]
   *             properties:
   *               placement:
   *                 type: string
   *                 enum: [convert_success, account_banner, producer_prompt, post_download_nudge]
   *     responses:
   *       204:
   *         description: Dismissal recorded
   *       400:
   *         description: Invalid placement value
   *       401:
   *         description: Not authenticated
   */
  router.post('/api/pitches/dismiss', RequireAuthentication, (req, res) =>
    controller.dismiss(req, res)
  );

  /**
   * @swagger
   * /api/pitches/auto-sync:
   *   get:
   *     summary: Whether to show the caller the producer prompt
   *     tags: [Pitches]
   *     security:
   *       - cookieAuth: []
   *     responses:
   *       200:
   *         description: Producer prompt eligibility
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 producerPrompt:
   *                   type: boolean
   *       401:
   *         description: Not authenticated
   */
  router.get('/api/pitches/auto-sync', RequireAuthentication, (req, res) =>
    controller.producerPromptEligibility(req, res)
  );

  return router;
};

export default PitchRouter;
