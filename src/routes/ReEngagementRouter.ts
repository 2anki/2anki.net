import express from 'express';
import type { Knex } from 'knex';

import { ReEngagementController } from '../controllers/ReEngagementController';
import { UnsubscribeController } from '../controllers/UnsubscribeController';
import ReEngagementRepository from '../data_layer/ReEngagementRepository';
import { getDatabase } from '../data_layer';
import { createUnsubscribeByTokenUseCase } from '../usecases/email/createUnsubscribeByTokenUseCase';

const ReEngagementRouter = (database: Knex = getDatabase()) => {
  const router = express.Router();
  const controller = new ReEngagementController(
    new ReEngagementRepository(database)
  );
  const unsubscribeController = new UnsubscribeController(
    createUnsubscribeByTokenUseCase(database)
  );

  /**
   * @swagger
   * /feedback/onboarding:
   *   get:
   *     summary: Send the survey link in delivered re-engagement emails to the uploader
   *     tags: [Re-engagement]
   *     responses:
   *       302:
   *         description: Redirect to the uploader
   */
  router.get('/feedback/onboarding', (_req, res) =>
    controller.redirectSurveyLink(res)
  );

  /**
   * @swagger
   * /feedback/onboarding:
   *   post:
   *     summary: Submit re-engagement survey feedback
   *     tags: [Re-engagement]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required: [token, stoppedReason, contentType]
   *             properties:
   *               token:
   *                 type: string
   *               stoppedReason:
   *                 type: string
   *               contentType:
   *                 type: string
   *               comment:
   *                 type: string
   *     responses:
   *       200:
   *         description: Feedback saved
   *       400:
   *         description: Missing required fields
   *       404:
   *         description: Token not found
   */
  router.post('/feedback/onboarding', (req, res) =>
    controller.submitFeedback(req, res)
  );

  /**
   * @swagger
   * /unsubscribe:
   *   get:
   *     summary: Unsubscribe the recipient of a campaign email
   *     description: |
   *       Opts the address the email went to out of campaign email, and the
   *       account too when there is one, then redirects to the page that
   *       confirms it. An unknown, empty or missing token redirects to the
   *       page that says the link no longer works.
   *     tags: [Email]
   *     parameters:
   *       - in: query
   *         name: uid
   *         schema:
   *           type: string
   *     responses:
   *       302:
   *         description: Redirect to /unsubscribed, or /unsubscribed?link=invalid
   *   post:
   *     summary: One-click unsubscribe (RFC 8058)
   *     description: |
   *       The List-Unsubscribe-Post target. Needs no session and no CSRF
   *       token; the uid identifies the recipient.
   *     tags: [Email]
   *     parameters:
   *       - in: query
   *         name: uid
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Recipient opted out
   *       404:
   *         description: Unknown token
   */
  router.get('/unsubscribe', (req, res) =>
    unsubscribeController.openLink(req, res)
  );
  router.post('/unsubscribe', (req, res) =>
    unsubscribeController.oneClick(req, res)
  );

  return router;
};

export default ReEngagementRouter;
