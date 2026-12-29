import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ChatPanel from './ChatPanel';

window.HTMLElement.prototype.scrollIntoView = vi.fn();

vi.mock('../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(),
}));

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

vi.mock('../../lib/backend/api', () => ({
  post: vi.fn(),
  postMultipart: vi.fn(),
  get: vi.fn().mockResolvedValue({ used: 0, limit: 20 }),
  patch: vi.fn(),
  del: vi.fn(),
}));

import { useUserLocals } from '../../lib/hooks/useUserLocals';

const FIRST_FILE = 'Qzx synthetic lecture.pdf';
const SECOND_FILE = 'Qzx synthetic handout.pdf';
const USER_TEXT = 'Qzx synthetic';

const consentedLocals = {
  data: {
    locals: {
      owner: 1,
      patreon: false,
      subscriber: true,
      subscriptionInfo: { active: true, email: '', linked_email: '' },
    },
    linked_email: '',
    user: {
      id: 1 as import('@server/data_layer/public/Users').UsersId,
      name: 'Test User',
      email: 'test@example.com',
      created_at: null,
      patreon: false,
      chat_consent_at: '2026-01-01T00:00:00.000Z',
    },
  },
  isLoading: false,
  error: null,
  isError: false,
  refetch: vi.fn(),
} as ReturnType<typeof useUserLocals>;

const attachFiles = async (panel: React.ReactElement, ...names: string[]) => {
  render(<MemoryRouter>{panel}</MemoryRouter>);
  const input = document.querySelector(
    'input[type="file"]'
  ) as HTMLInputElement;
  fireEvent.change(input, {
    target: {
      files: names.map(
        (name) => new File(['%PDF'], name, { type: 'application/pdf' })
      ),
    },
  });
  await screen.findAllByRole('button', { name: 'Remove file' });
};

const attributesHoldingUserText = () =>
  document.querySelectorAll(
    ['aria-label', 'title', 'alt', 'placeholder']
      .map((attribute) => `[${attribute}*="${USER_TEXT}"]`)
      .join(', ')
  );

describe('ChatPanel keeps attached file names out of Hotjar-recorded attributes', () => {
  beforeEach(() => {
    vi.mocked(useUserLocals).mockReturnValue(consentedLocals);
  });

  it.each([
    ['the Chat page', <ChatPanel key="chat" />],
    [
      'the upload page',
      <ChatPanel
        key="upload"
        initialPrompt="Make cards from my upload"
        cameFromUpload
      />,
    ],
  ])(
    'puts no attached file name in an aria-label, title, alt or placeholder on %s',
    async (_surface, panel) => {
      await attachFiles(panel, FIRST_FILE, SECOND_FILE);

      expect(attributesHoldingUserText()).toHaveLength(0);
    }
  );

  it.each([FIRST_FILE, SECOND_FILE])(
    'describes the Remove file button with its file name, %s',
    async (name) => {
      await attachFiles(<ChatPanel />, FIRST_FILE, SECOND_FILE);

      expect(
        screen.getByRole('button', { name: 'Remove file', description: name })
      ).toBeInTheDocument();
    }
  );

  it.each([FIRST_FILE, SECOND_FILE])(
    'keeps the visible file name %s inside a Hotjar-suppressed element',
    async (name) => {
      await attachFiles(<ChatPanel />, FIRST_FILE, SECOND_FILE);

      expect(
        screen.getByText(name).closest('[data-hj-suppress]')
      ).not.toBeNull();
    }
  );

  it('builds the description id from the attachment id, never the name', async () => {
    await attachFiles(<ChatPanel />, FIRST_FILE);

    const describedBy =
      screen
        .getByRole('button', { name: 'Remove file' })
        .getAttribute('aria-describedby') ?? '';
    expect(describedBy).toMatch(/^chat-attachment-name-/);
    expect(describedBy).not.toContain('synthetic');
  });
});
