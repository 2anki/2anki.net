import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ChangeEmail } from './ChangeEmail';

vi.mock('../../../lib/backend/api', () => ({
  post: vi.fn(),
}));
vi.mock('../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));
vi.mock('../../../lib/hooks/useUserLocals', () => ({
  useUserLocals: vi.fn(),
}));

import { post } from '../../../lib/backend/api';
import { track } from '../../../lib/analytics/track';
import { useUserLocals } from '../../../lib/hooks/useUserLocals';

const mockPost = post as ReturnType<typeof vi.fn>;
const mockTrack = track as ReturnType<typeof vi.fn>;
const mockUseUserLocals = useUserLocals as ReturnType<typeof vi.fn>;
const refetch = vi.fn();

const TYPED_SECRET = 'secret-value';

const openForm = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Change email' }));
  fireEvent.change(screen.getByLabelText('New email'), {
    target: { value: 'new@example.com' },
  });
  fireEvent.change(screen.getByLabelText('Current password'), {
    target: { value: TYPED_SECRET },
  });
};

describe('ChangeEmail', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockTrack.mockReset();
    refetch.mockReset();
    mockUseUserLocals.mockReturnValue({ data: {}, refetch });
  });

  it('shows the collapsed toggle by default', () => {
    render(<ChangeEmail />);
    expect(screen.getByRole('button', { name: 'Change email' })).toBeTruthy();
  });

  it('reveals the form fields when expanded', () => {
    render(<ChangeEmail />);
    fireEvent.click(screen.getByRole('button', { name: 'Change email' }));
    expect(screen.getByLabelText('New email')).toBeTruthy();
    expect(screen.getByLabelText('Current password')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Send confirmation link' })
    ).toBeTruthy();
  });

  it('tracks and refetches after a successful request', async () => {
    mockPost.mockResolvedValue({ ok: true });
    render(<ChangeEmail />);
    openForm();
    fireEvent.click(
      screen.getByRole('button', { name: 'Send confirmation link' })
    );

    await waitFor(() => {
      expect(mockTrack).toHaveBeenCalledWith('email_change_requested');
      expect(refetch).toHaveBeenCalled();
    });
    expect(mockPost).toHaveBeenCalledWith('/api/users/email-change/request', {
      new_email: 'new@example.com',
      password: TYPED_SECRET,
    });
  });

  it('shows the server error message in an alert', async () => {
    mockPost.mockResolvedValue({
      ok: false,
      json: async () => ({ message: 'That password is not correct.' }),
    });
    render(<ChangeEmail />);
    openForm();
    fireEvent.click(
      screen.getByRole('button', { name: 'Send confirmation link' })
    );

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(
        'That password is not correct.'
      );
    });
  });

  it('offers a set-a-password link for OAuth-only accounts', async () => {
    mockPost.mockResolvedValue({
      ok: false,
      json: async () => ({
        reason: 'set_password_first',
        message: 'Set a password first, then change your email from here.',
      }),
    });
    render(<ChangeEmail />);
    openForm();
    fireEvent.click(
      screen.getByRole('button', { name: 'Send confirmation link' })
    );

    await waitFor(() => {
      expect(
        screen
          .getByRole('link', { name: 'Set a password' })
          .getAttribute('href')
      ).toBe('/forgot');
    });
  });

  it('keeps the pending new email address inside a Hotjar-suppressed element', () => {
    mockUseUserLocals.mockReturnValue({
      data: {
        pending_email_change: {
          new_email: 'qzx-synthetic@example.com',
          requested_at: new Date().toISOString(),
        },
      },
      refetch,
    });
    render(<ChangeEmail />);

    expect(
      screen
        .getByText(/qzx-synthetic@example.com/)
        .closest('[data-hj-suppress]')
    ).not.toBeNull();
  });

  it('renders the pending panel and cancels on request', async () => {
    mockPost.mockResolvedValue({ ok: true });
    mockUseUserLocals.mockReturnValue({
      data: {
        pending_email_change: {
          new_email: 'pending@example.com',
          requested_at: new Date().toISOString(),
        },
      },
      refetch,
    });
    render(<ChangeEmail />);

    expect(screen.getByText('Check your new inbox')).toBeTruthy();
    expect(screen.getByText(/pending@example.com/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel change' }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/api/users/email-change/cancel',
        {}
      );
      expect(refetch).toHaveBeenCalled();
    });
  });

  it('keeps the form editable after a dropped connection and restores focus on cancel', async () => {
    mockPost.mockRejectedValueOnce(new TypeError('offline'));
    render(<ChangeEmail />);
    openForm();
    expect(screen.getByLabelText('New email')).toHaveFocus();
    fireEvent.click(
      screen.getByRole('button', { name: 'Send confirmation link' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again');
    expect(screen.getByLabelText('New email')).toHaveValue('new@example.com');
    expect(
      screen.getByRole('button', { name: 'Send confirmation link' })
    ).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Change email' })).toHaveFocus();
    expect(screen.queryByLabelText('Current password')).toBeNull();
  });

  it('keeps a pending change visible when cancellation fails', async () => {
    mockUseUserLocals.mockReturnValue({
      data: { pending_email_change: { new_email: 'pending@example.com' } },
      refetch,
    });
    mockPost.mockResolvedValueOnce({ ok: false });
    render(<ChangeEmail />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel change' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again');
    expect(screen.getByText(/pending@example.com/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel change' })).toBeEnabled();
    expect(refetch).not.toHaveBeenCalled();
  });
});
