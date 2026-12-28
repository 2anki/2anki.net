import { vi } from 'vitest';
const send = vi.hoisted(() =>
  vi.fn().mockResolvedValue([{ statusCode: 202 }, {}])
);

vi.mock('@sendgrid/mail', () => {
  const sgMailMock = { setApiKey: vi.fn(), send };
  return { ...sgMailMock, default: sgMailMock };
});

import { getDefaultEmailService, IEmailService } from './EmailService';
import { EMAIL_CATEGORIES } from './constants';

describe('EmailService account and feedback mail categories', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SENDGRID_API_KEY = 'test-key';
    process.env.DOMAIN = 'https://2anki.net';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function lastCategories(): string[] | undefined {
    const calls = send.mock.calls;
    return (calls[calls.length - 1][0] as { categories?: string[] }).categories;
  }

  const cases: {
    category: string;
    run: (s: IEmailService) => Promise<unknown>;
  }[] = [
    {
      category: EMAIL_CATEGORIES.emailChangeConfirmation,
      run: (s) =>
        s.sendEmailChangeConfirmationEmail(
          'new@example.com',
          'https://2anki.net/confirm?t=abc'
        ),
    },
    {
      category: EMAIL_CATEGORIES.emailChangeNotification,
      run: (s) =>
        s.sendEmailChangeNotificationEmail(
          'old@example.com',
          'new@example.com'
        ),
    },
    {
      category: EMAIL_CATEGORIES.accountDeletionCode,
      run: (s) => s.sendAccountDeletionCodeEmail('user@example.com', '123456'),
    },
    {
      category: EMAIL_CATEGORIES.accountDeletedNotice,
      run: (s) => s.sendAccountDeletedNoticeEmail('user@example.com', null),
    },
    {
      category: EMAIL_CATEGORIES.lowRatingFeedback,
      run: (s) =>
        s.sendLowRatingFeedbackEmail({
          rating: 2,
          comment: 'Cards came out empty',
          page: '/upload',
          replyTo: 'user@example.com',
          matchesAccount: false,
          accountEmailVerified: false,
          userId: null,
          latestJobId: null,
          latestJobStatus: null,
          latestUploadId: null,
          latestUploadAt: null,
          plan: null,
        }),
    },
  ];

  it.each(cases)(
    'tags $category so the webhook keeps its bounces',
    async ({ category, run }) => {
      await run(getDefaultEmailService());

      expect(lastCategories()).toEqual([category]);
    }
  );
});
