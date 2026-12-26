import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import RegisterForm from './RegisterForm';

const registerMock = vi.fn();

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    register: registerMock,
  }),
}));

vi.mock('../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

describe('RegisterForm account claim return', () => {
  let hrefValue: string;

  beforeEach(() => {
    registerMock.mockReset();
    localStorage.clear();
    globalThis.sessionStorage.clear();
    hrefValue = 'http://localhost/register';
    vi.stubGlobal('location', {
      origin: 'http://localhost',
      search: '',
      get href() {
        return hrefValue;
      },
      set href(value: string) {
        hrefValue = value;
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns a new signup to the claim page it came from', async () => {
    registerMock.mockResolvedValue({ status: 200 });

    render(
      <MemoryRouter initialEntries={['/register']}>
        <RegisterForm setErrorMessage={vi.fn()} redirect="/account/claim" />
      </MemoryRouter>
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), {
      target: { value: 'taken@example.com' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'supersecret' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));

    await waitFor(() => expect(hrefValue).toBe('/account/claim'));
  });
});
