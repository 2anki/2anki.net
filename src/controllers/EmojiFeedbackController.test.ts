import { vi, type Mocked } from 'vitest';
import { Request, Response } from 'express';

import EmojiFeedbackController from './EmojiFeedbackController';
import { IEmojiFeedbackRepository } from '../data_layer/EmojiFeedbackRepository';
import type { ILowRatingContextRepository } from '../data_layer/LowRatingContextRepository';
import type { IEmailService } from '../services/EmailService/EmailService';
import { InMemoryRateLimiter } from '../lib/rateLimit/InMemoryRateLimiter';
import { NotifyLowRatingUseCase } from '../usecases/feedback/NotifyLowRatingUseCase';
import type { IRatedConversionResolver } from '../usecases/feedback/ResolveRatedConversionUseCase';

process.env.THE_HASHING_SECRET = 'test-secret-for-feedback';

function buildMocks() {
  const repo: Mocked<IEmojiFeedbackRepository> = {
    insert: vi.fn().mockResolvedValue(7),
    attachFollowUp: vi.fn().mockResolvedValue({
      rating: 1,
      page: 'downloads/deck_done',
      owner: null,
    }),
    countByRating: vi.fn().mockResolvedValue([]),
    recentComments: vi.fn().mockResolvedValue([]),
    countLowRatingsFromEmailOnDay: vi.fn().mockResolvedValue(1),
  };
  const contextRepo: Mocked<ILowRatingContextRepository> = {
    getByOwner: vi.fn().mockResolvedValue(null),
  };
  const sendLowRatingFeedbackEmail = vi.fn().mockResolvedValue(undefined);
  const emailService = {
    sendLowRatingFeedbackEmail,
  } as unknown as IEmailService;
  const rateLimiter = new InMemoryRateLimiter({
    windowMs: 60 * 60 * 1000,
    perKeyMax: 100,
    globalMax: 100,
  });
  const notifier = new NotifyLowRatingUseCase(
    repo,
    contextRepo,
    emailService,
    rateLimiter
  );
  const conversionResolver: Mocked<IRatedConversionResolver> = {
    resolve: vi.fn().mockResolvedValue({ jobId: null, uploadId: null }),
  };
  const controller = new EmojiFeedbackController(
    repo,
    notifier,
    conversionResolver
  );
  const req = { body: {} } as Request;
  const res = {
    locals: {},
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response;
  return {
    repo,
    contextRepo,
    conversionResolver,
    sendLowRatingFeedbackEmail,
    controller,
    req,
    res,
  };
}

describe('EmojiFeedbackController follow-up', () => {
  const tokenFor = async () => {
    const { controller, req, res } = buildMocks();
    req.body = { rating: 1, page: 'downloads/deck_done' };
    await controller.submit(req, res);
    return (res.json as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
      id: number;
      token: string;
    };
  };

  it('returns the saved row id and a follow-up token on the first tap', async () => {
    const body = await tokenFor();
    expect(body.id).toBe(7);
    expect(body.token).toMatch(/^[0-9a-f]{64}$/);
  });

  it('attaches the comment and email when the token matches', async () => {
    const { id, token } = await tokenFor();
    const { controller, req, res, repo } = buildMocks();
    req.params = { id: String(id) };
    req.body = { token, comment: ' images vanished ', email: 'a@b.co' };
    await controller.followUp(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(repo.attachFollowUp).toHaveBeenCalledWith(7, {
      comment: 'images vanished',
      email: 'a@b.co',
    });
  });

  it('still saves the rating when the follow-up token cannot be made', async () => {
    const saved = process.env.THE_HASHING_SECRET;
    delete process.env.THE_HASHING_SECRET;
    try {
      const { controller, req, res } = buildMocks();
      req.body = { rating: 5, page: 'downloads/deck_done' };
      await controller.submit(req, res);
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ id: 7, token: null })
      );
    } finally {
      process.env.THE_HASHING_SECRET = saved;
    }
  });

  it('refuses a token that belongs to another row', async () => {
    const { token } = await tokenFor();
    const { controller, req, res, repo } = buildMocks();
    req.params = { id: '8' };
    req.body = { token, comment: 'hi' };
    await controller.followUp(req, res);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(repo.attachFollowUp).not.toHaveBeenCalled();
  });

  it('emails support when a low rating gets a reply address', async () => {
    const { id, token } = await tokenFor();
    const { controller, req, res, sendLowRatingFeedbackEmail } = buildMocks();
    req.params = { id: String(id) };
    req.body = { token, comment: 'x', email: 'a@b.co' };
    await controller.followUp(req, res);
    expect(sendLowRatingFeedbackEmail).toHaveBeenCalledTimes(1);
  });

  it('names the pass of the rating owner when a Downloads rating gets their address', async () => {
    const { id, token } = await tokenFor();
    const {
      controller,
      repo,
      contextRepo,
      req,
      res,
      sendLowRatingFeedbackEmail,
    } = buildMocks();
    repo.attachFollowUp.mockResolvedValue({
      rating: 1,
      page: 'downloads/deck_done',
      owner: 4242,
    });
    contextRepo.getByOwner.mockResolvedValue({
      email: 'a@b.co',
      emailVerified: true,
      userId: '4242',
      isLifetime: false,
      hasActiveSubscription: false,
      activePass: {
        id: 41,
        user_id: 4242,
        kind: '120d',
        expires_at: new Date('2027-03-01T12:00:00.000Z'),
        stripe_payment_intent_id: 'pi_fixture',
      },
      latestJobId: null,
      latestJobStatus: null,
      latestUploadId: 912,
      latestUploadAt: new Date('2026-11-02T09:30:00.000Z'),
    });
    req.params = { id: String(id) };
    req.body = { token, comment: 'x', email: 'a@b.co' };

    await controller.followUp(req, res);

    expect(contextRepo.getByOwner).toHaveBeenCalledWith(4242, expect.any(Date));
    expect(sendLowRatingFeedbackEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        matchesAccount: true,
        accountEmailVerified: true,
        userId: '4242',
        plan: 'Semester Pass (120d), active until 2027-03-01 12:00 UTC',
        latestUploadId: 912,
      })
    );
  });
});

describe('EmojiFeedbackController', () => {
  it('returns 400 when rating is missing', async () => {
    const { controller, req, res } = buildMocks();
    req.body = { page: '/upload' };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when rating is out of range', async () => {
    const { controller, req, res } = buildMocks();
    req.body = { rating: 6, page: '/upload' };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when rating is not an integer', async () => {
    const { controller, req, res } = buildMocks();
    req.body = { rating: 3.5, page: '/upload' };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 400 when page is missing', async () => {
    const { controller, req, res } = buildMocks();
    req.body = { rating: 3 };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('returns 201 with valid rating and page', async () => {
    const { controller, req, res, repo } = buildMocks();
    req.body = { rating: 4, page: '/upload' };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(repo.insert).toHaveBeenCalledWith({
      rating: 4,
      comment: null,
      page: '/upload',
      email: null,
      owner: null,
      jobId: null,
      uploadId: null,
      inputFormat: null,
      fileFormat: null,
      outcome: null,
    });
  });

  it('passes comment when provided', async () => {
    const { controller, req, res, repo } = buildMocks();
    req.body = { rating: 5, page: '/notion', comment: 'Great tool!' };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(repo.insert).toHaveBeenCalledWith({
      rating: 5,
      comment: 'Great tool!',
      page: '/notion',
      email: null,
      owner: null,
      jobId: null,
      uploadId: null,
      inputFormat: null,
      fileFormat: null,
      outcome: null,
    });
  });

  it('stores null email when none is provided', async () => {
    const { controller, req, res, repo } = buildMocks();
    req.body = { rating: 4, page: '/whats-new' };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(repo.insert.mock.calls[0][0].email).toBeNull();
  });

  it('persists a trimmed valid email when provided', async () => {
    const { controller, req, res, repo } = buildMocks();
    req.body = {
      rating: 5,
      page: '/whats-new',
      email: '  learner@example.com  ',
    };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(repo.insert.mock.calls[0][0].email).toBe('learner@example.com');
  });

  it('stores null when the email is malformed', async () => {
    const { controller, req, res, repo } = buildMocks();
    req.body = { rating: 3, page: '/whats-new', email: 'not-an-email' };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(repo.insert.mock.calls[0][0].email).toBeNull();
  });

  it('truncates long comments to 2000 chars', async () => {
    const { controller, req, res, repo } = buildMocks();
    const longComment = 'x'.repeat(3000);
    req.body = { rating: 3, page: '/upload', comment: longComment };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    const insertCall = repo.insert.mock.calls[0][0];
    expect(insertCall.comment).toHaveLength(2000);
  });

  it('returns 500 when repository throws and does not notify', async () => {
    const { controller, req, res, repo, sendLowRatingFeedbackEmail } =
      buildMocks();
    repo.insert.mockRejectedValueOnce(new Error('db error'));
    req.body = { rating: 2, page: '/upload', email: 'learner@example.com' };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(sendLowRatingFeedbackEmail).not.toHaveBeenCalled();
  });

  it('emails support when a low rating leaves an email', async () => {
    const { controller, req, res, sendLowRatingFeedbackEmail } = buildMocks();
    req.body = {
      rating: 1,
      page: '/upload',
      comment: 'cards are wrong',
      email: 'learner@example.com',
    };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(sendLowRatingFeedbackEmail).toHaveBeenCalledTimes(1);
    expect(sendLowRatingFeedbackEmail.mock.calls[0][0]).toMatchObject({
      rating: 1,
      comment: 'cards are wrong',
      page: '/upload',
      replyTo: 'learner@example.com',
      matchesAccount: false,
    });
  });

  it('emails support for a low Downloads-prompt rating that leaves an email', async () => {
    const { controller, req, res, sendLowRatingFeedbackEmail } = buildMocks();
    req.body = {
      rating: 1,
      page: 'downloads/deck_done',
      email: 'learner@example.com',
    };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(sendLowRatingFeedbackEmail).toHaveBeenCalledTimes(1);
    expect(sendLowRatingFeedbackEmail.mock.calls[0][0]).toMatchObject({
      rating: 1,
      page: '/downloads',
      replyTo: 'learner@example.com',
    });
  });

  it('does not email a satisfied rating that leaves an email', async () => {
    const { controller, req, res, sendLowRatingFeedbackEmail } = buildMocks();
    req.body = { rating: 5, page: '/upload', email: 'learner@example.com' };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(sendLowRatingFeedbackEmail).not.toHaveBeenCalled();
  });

  it('does not email a low rating without an email', async () => {
    const { controller, req, res, sendLowRatingFeedbackEmail } = buildMocks();
    req.body = { rating: 2, page: '/upload' };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(sendLowRatingFeedbackEmail).not.toHaveBeenCalled();
  });

  it('folds a second same-day low rating from the same email', async () => {
    const { controller, req, res, repo, sendLowRatingFeedbackEmail } =
      buildMocks();
    repo.countLowRatingsFromEmailOnDay.mockResolvedValue(2);
    req.body = { rating: 1, page: '/upload', email: 'learner@example.com' };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(sendLowRatingFeedbackEmail).not.toHaveBeenCalled();
  });

  it('still returns 201 when the support email fails', async () => {
    const { controller, req, res, sendLowRatingFeedbackEmail } = buildMocks();
    sendLowRatingFeedbackEmail.mockRejectedValueOnce(
      new Error('sendgrid down')
    );
    req.body = { rating: 1, page: '/upload', email: 'learner@example.com' };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(sendLowRatingFeedbackEmail).toHaveBeenCalledTimes(1);
  });

  it('stores the owner from the session, never from the body', async () => {
    const { controller, req, res, repo } = buildMocks();
    (res.locals as Record<string, unknown>).owner = 21770;
    req.body = { rating: 5, page: 'downloads/deck_done', owner: 99999 };
    await controller.submit(req, res);
    expect(repo.insert.mock.calls[0][0].owner).toBe(21770);
  });

  it('resolves the rated conversion and stores the verified ids', async () => {
    const { controller, req, res, repo, conversionResolver } = buildMocks();
    (res.locals as Record<string, unknown>).owner = 21770;
    conversionResolver.resolve.mockResolvedValue({ jobId: 10, uploadId: null });
    req.body = {
      rating: 1,
      page: 'downloads/deck_done',
      job_id: 10,
      upload_id: 20,
      input_format: 'notion',
    };
    await controller.submit(req, res);
    expect(conversionResolver.resolve).toHaveBeenCalledWith({
      owner: 21770,
      jobId: 10,
      uploadId: 20,
    });
    const inserted = repo.insert.mock.calls[0][0];
    expect(inserted.jobId).toBe(10);
    expect(inserted.uploadId).toBeNull();
    expect(inserted.inputFormat).toBe('notion');
  });

  it('stores a null conversion when the resolver rejects the ids', async () => {
    const { controller, req, res, repo, conversionResolver } = buildMocks();
    (res.locals as Record<string, unknown>).owner = 21770;
    conversionResolver.resolve.mockResolvedValue({
      jobId: null,
      uploadId: null,
    });
    req.body = {
      rating: 1,
      page: 'downloads/deck_done',
      job_id: 777,
      input_format: 'upload',
    };
    await controller.submit(req, res);
    const inserted = repo.insert.mock.calls[0][0];
    expect(inserted.jobId).toBeNull();
    expect(inserted.uploadId).toBeNull();
    expect(inserted.inputFormat).toBe('upload');
  });

  it('keeps the connector input format a connector deck row sends', async () => {
    const { controller, req, res, repo } = buildMocks();
    req.body = {
      rating: 1,
      page: 'downloads/deck_done',
      input_format: 'mcp',
    };
    await controller.submit(req, res);
    expect(repo.insert.mock.calls[0][0].inputFormat).toBe('mcp');
  });

  it('stores a null input format when the body omits it', async () => {
    const { controller, req, res, repo } = buildMocks();
    req.body = { rating: 5, page: 'downloads/deck_done' };
    await controller.submit(req, res);
    expect(repo.insert.mock.calls[0][0].inputFormat).toBeNull();
  });

  it('drops an input format outside the known deck sources', async () => {
    const { controller, req, res, repo } = buildMocks();
    req.body = {
      rating: 5,
      page: 'downloads/deck_done',
      input_format: 'constructor',
    };
    await controller.submit(req, res);
    expect(repo.insert.mock.calls[0][0].inputFormat).toBeNull();
  });

  it('rejects an id above the signed 32-bit range before resolving', async () => {
    const { controller, req, res, conversionResolver } = buildMocks();
    (res.locals as Record<string, unknown>).owner = 21770;
    req.body = {
      rating: 1,
      page: 'downloads/deck_done',
      job_id: 2147483648,
    };
    await controller.submit(req, res);
    expect(conversionResolver.resolve).toHaveBeenCalledWith({
      owner: 21770,
      jobId: null,
      uploadId: null,
    });
  });

  it('stores the file format and outcome a negative upload rating sends', async () => {
    const { controller, req, res, repo } = buildMocks();
    req.body = {
      rating: 1,
      page: '/upload',
      file_format: 'pdf',
      outcome: 'success',
    };
    await controller.submit(req, res);
    const inserted = repo.insert.mock.calls[0][0];
    expect(inserted.fileFormat).toBe('pdf');
    expect(inserted.outcome).toBe('success');
  });

  it.each(['notion', 'photo', 'docx', 'apkg'])(
    'keeps the source kind %s',
    async (fileFormat) => {
      const { controller, req, res, repo } = buildMocks();
      req.body = { rating: 1, page: '/upload', file_format: fileFormat };
      await controller.submit(req, res);
      expect(repo.insert.mock.calls[0][0].fileFormat).toBe(fileFormat);
    }
  );

  it('lowercases an allowlisted file format', async () => {
    const { controller, req, res, repo } = buildMocks();
    req.body = { rating: 1, page: '/upload', file_format: ' PDF ' };
    await controller.submit(req, res);
    expect(repo.insert.mock.calls[0][0].fileFormat).toBe('pdf');
  });

  it('records a failed conversion outcome', async () => {
    const { controller, req, res, repo } = buildMocks();
    req.body = { rating: 1, page: '/upload', outcome: 'failure' };
    await controller.submit(req, res);
    expect(repo.insert.mock.calls[0][0].outcome).toBe('failure');
  });

  it.each([
    'notes.pdf',
    'Lecture 4 cardiology',
    'other',
    'unknown',
    'constructor',
    'toString',
    '__proto__',
    '',
    42,
    null,
    ['pdf'],
    { pdf: true },
  ])('stores a null file format for %j', async (fileFormat) => {
    const { controller, req, res, repo } = buildMocks();
    req.body = { rating: 1, page: '/upload', file_format: fileFormat };
    await controller.submit(req, res);
    expect(repo.insert.mock.calls[0][0].fileFormat).toBeNull();
  });

  it.each([
    'done',
    'SUCCESS-ish',
    'constructor',
    'toString',
    '',
    1,
    true,
    null,
    ['success'],
  ])('stores a null outcome for %j', async (outcome) => {
    const { controller, req, res, repo } = buildMocks();
    req.body = { rating: 1, page: '/upload', outcome };
    await controller.submit(req, res);
    expect(repo.insert.mock.calls[0][0].outcome).toBeNull();
  });

  it('still stores the rating when resolving the conversion throws', async () => {
    const { controller, req, res, repo, conversionResolver } = buildMocks();
    (res.locals as Record<string, unknown>).owner = 21770;
    conversionResolver.resolve.mockRejectedValueOnce(new Error('db down'));
    req.body = { rating: 1, page: 'downloads/deck_done', job_id: 10 };
    await controller.submit(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    const inserted = repo.insert.mock.calls[0][0];
    expect(inserted.jobId).toBeNull();
    expect(inserted.uploadId).toBeNull();
  });
});
