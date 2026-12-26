import { describe, it, expect, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { NewPasswordPage } from './NewsPasswordPage';

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ newPassword: vi.fn() }),
}));

describe('NewPasswordPage', () => {
  it('tells the page not to send its address as a referrer', async () => {
    render(<NewPasswordPage setErrorMessage={vi.fn()} />);

    await waitFor(() => {
      expect(
        document.head
          .querySelector('meta[name="referrer"]')
          ?.getAttribute('content')
      ).toBe('no-referrer');
    });
  });
});
