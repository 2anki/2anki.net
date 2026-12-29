import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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

function renderInlineFilledIn() {
  render(
    <MemoryRouter initialEntries={['/upload']}>
      <RegisterForm
        setErrorMessage={vi.fn()}
        redirect="/upload"
        variant="inline"
      />
    </MemoryRouter>
  );
  fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), {
    target: { value: 'student@example.com' },
  });
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'supersecret' },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  return screen.getByLabelText('Password');
}

async function flushPendingWork() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('RegisterForm inline Enter during IME composition', () => {
  beforeEach(() => {
    registerMock.mockReset();
    registerMock.mockResolvedValue({ status: 200 });
    localStorage.clear();
    globalThis.sessionStorage.clear();
  });

  it('does not sign up on an Enter that confirms a composition', async () => {
    const password = renderInlineFilledIn();

    fireEvent.keyDown(password, { key: 'Enter', isComposing: true });
    await flushPendingWork();

    expect(registerMock).not.toHaveBeenCalled();
  });

  it('does not sign up on an Enter Safari reports as keyCode 229', async () => {
    const password = renderInlineFilledIn();

    fireEvent.keyDown(password, { key: 'Enter', keyCode: 229 });
    await flushPendingWork();

    expect(registerMock).not.toHaveBeenCalled();
  });

  it('signs up on a plain Enter', async () => {
    const password = renderInlineFilledIn();

    fireEvent.keyDown(password, { key: 'Enter', keyCode: 13 });

    await waitFor(() => expect(registerMock).toHaveBeenCalledTimes(1));
  });
});
