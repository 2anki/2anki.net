import { vi, type Mocked } from 'vitest';
import { Request, Response } from 'express';

import { ReEngagementController } from './ReEngagementController';
import type { IReEngagementRepository } from '../data_layer/ReEngagementRepository';

function buildMocks() {
  const repo: Mocked<IReEngagementRepository> = {
    hasBeenSent: vi.fn().mockResolvedValue(false),
    recordSend: vi.fn().mockResolvedValue(1),
    releaseSend: vi.fn().mockResolvedValue(undefined),
    saveResponse: vi.fn().mockResolvedValue(undefined),
    findByToken: vi.fn().mockResolvedValue(null),
    getUsersToEmail: vi.fn().mockResolvedValue([]),
  };
  const controller = new ReEngagementController(repo);
  const req = { body: {}, query: {} } as unknown as Request;
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response;
  return { repo, controller, req, res };
}

describe('ReEngagementController.redirectSurveyLink', () => {
  beforeEach(() => vi.stubEnv('DOMAIN', 'https://2anki.net'));

  afterEach(() => vi.unstubAllEnvs());

  it('sends the click to the uploader without reading the token', () => {
    const { controller, repo } = buildMocks();
    const res = { redirect: vi.fn() } as unknown as Response;

    controller.redirectSurveyLink(res);

    expect(res.redirect).toHaveBeenCalledWith(302, 'https://2anki.net/upload');
    expect(repo.findByToken).not.toHaveBeenCalled();
  });
});

describe('ReEngagementController.submitFeedback', () => {
  it('returns 400 when token is missing', async () => {
    const { controller, req, res } = buildMocks();
    req.body = { stoppedReason: 'Other', contentType: 'Notion' };
    await controller.submitFeedback(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when stoppedReason is missing', async () => {
    const { controller, req, res } = buildMocks();
    req.body = { token: 'abc', contentType: 'Notion' };
    await controller.submitFeedback(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when contentType is missing', async () => {
    const { controller, req, res } = buildMocks();
    req.body = { token: 'abc', stoppedReason: 'Other' };
    await controller.submitFeedback(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 404 when token is not found', async () => {
    const { controller, req, res } = buildMocks();
    req.body = {
      token: 'bad-token',
      stoppedReason: 'Other',
      contentType: 'Notion',
    };
    await controller.submitFeedback(req, res);
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('returns 200 and saves response when token is valid', async () => {
    const { controller, req, res, repo } = buildMocks();
    repo.findByToken.mockResolvedValue({ id: 5, userId: 3 });
    req.body = {
      token: 'valid-token',
      stoppedReason: "Didn't have content ready",
      contentType: 'Notion',
      comment: 'Great tool!',
    };
    await controller.submitFeedback(req, res);
    expect(repo.saveResponse).toHaveBeenCalledWith(
      5,
      "Didn't have content ready",
      'Notion',
      'Great tool!'
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('passes null comment when comment is absent', async () => {
    const { controller, req, res, repo } = buildMocks();
    repo.findByToken.mockResolvedValue({ id: 5, userId: 3 });
    req.body = {
      token: 'valid-token',
      stoppedReason: 'Other',
      contentType: 'PDF',
    };
    await controller.submitFeedback(req, res);
    expect(repo.saveResponse).toHaveBeenCalledWith(5, 'Other', 'PDF', null);
  });
});
