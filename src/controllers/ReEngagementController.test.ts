import { vi } from 'vitest';
import { Response } from 'express';

import { ReEngagementController } from './ReEngagementController';

describe('ReEngagementController.redirectSurveyLink', () => {
  beforeEach(() => vi.stubEnv('DOMAIN', 'https://2anki.net'));

  afterEach(() => vi.unstubAllEnvs());

  it('sends the click to the uploader', () => {
    const controller = new ReEngagementController();
    const res = { redirect: vi.fn() } as unknown as Response;

    controller.redirectSurveyLink(res);

    expect(res.redirect).toHaveBeenCalledWith(302, 'https://2anki.net/upload');
  });
});
