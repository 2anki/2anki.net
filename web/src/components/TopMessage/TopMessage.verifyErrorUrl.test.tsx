import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';
import TopMessage from './TopMessage';

function renderAtUrl(url: string) {
  globalThis.history.pushState({}, '', url);
  return render(
    <MemoryRouter initialEntries={[url]}>
      <TopMessage />
    </MemoryRouter>
  );
}

describe('TopMessage reading verify_error from the real URL', () => {
  afterEach(() => {
    globalThis.history.pushState({}, '', '/');
  });

  it('shows the expired-link notice on /login?verify_error=expired', () => {
    renderAtUrl('/login?verify_error=expired');
    expect(
      screen.getByText(
        'This link has expired or was already used. Sign in to continue.'
      )
    ).toBeInTheDocument();
  });

  it('shows the general notice for a value the server never sends', () => {
    renderAtUrl('/login?verify_error=__proto__');
    expect(
      screen.getByText("This link didn't work. Sign in to continue.")
    ).toBeInTheDocument();
  });

  it('shows no link notice on a plain /login', () => {
    renderAtUrl('/login');
    expect(screen.queryByText(/This link/)).toBeNull();
  });
});
