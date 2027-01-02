import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { LogOutEverywhere } from './LogOutEverywhere';
import { SignOutEverywhereFailedError } from '../../../lib/errors/SignOutEverywhereFailedError';

const logoutEverywhere = vi.fn();

vi.mock('../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ logoutEverywhere }),
}));

describe('LogOutEverywhere', () => {
  beforeEach(() => {
    logoutEverywhere.mockReset();
    logoutEverywhere.mockResolvedValue(undefined);
  });

  it('renders the trigger button and does not revoke before confirming', () => {
    render(<LogOutEverywhere />);

    expect(
      screen.getByRole('button', { name: 'Log out everywhere' })
    ).toBeInTheDocument();
    expect(logoutEverywhere).not.toHaveBeenCalled();
  });

  it('revokes every session when the confirm step is clicked', async () => {
    render(<LogOutEverywhere />);

    fireEvent.click(screen.getByRole('button', { name: 'Log out everywhere' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(logoutEverywhere).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the confirm step is cancelled', () => {
    render(<LogOutEverywhere />);

    fireEvent.click(screen.getByRole('button', { name: 'Log out everywhere' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(logoutEverywhere).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Log out everywhere' })
    ).toBeInTheDocument();
  });

  it.each([401, 500])(
    'tells the user other sessions may still be signed in when the server answers %s',
    async (status) => {
      logoutEverywhere.mockRejectedValue(
        new SignOutEverywhereFailedError(status)
      );
      render(<LogOutEverywhere />);

      fireEvent.click(
        screen.getByRole('button', { name: 'Log out everywhere' })
      );
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        "Couldn't log out your other sessions."
      );
      expect(
        screen.getByText(
          'Other devices may still be signed in. Sign in again, then repeat Log out everywhere.'
        )
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled();
    }
  );

  it('moves focus back to Confirm after a failed attempt', async () => {
    logoutEverywhere.mockRejectedValue(new SignOutEverywhereFailedError(500));
    render(<LogOutEverywhere />);

    fireEvent.click(screen.getByRole('button', { name: 'Log out everywhere' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await screen.findByRole('alert');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Confirm' })).toHaveFocus()
    );
  });

  it('focuses the safe action only during confirmation and returns to the trigger', () => {
    render(<LogOutEverywhere />);
    const open = () =>
      screen.getByRole('button', { name: 'Log out everywhere' });
    expect(open()).not.toHaveFocus();
    fireEvent.click(open());
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveFocus();
    fireEvent.click(cancel);
    expect(open()).toHaveFocus();
    expect(logoutEverywhere).not.toHaveBeenCalled();
  });
});
