import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';
import TopMessage from './TopMessage';

const queryParams = new Map<string, string>();

vi.mock('../../lib/hooks/useQuery', () => ({
  default: () => ({
    get: (key: string) => queryParams.get(key) ?? null,
  }),
}));

function renderWithError(error: string | null) {
  queryParams.clear();
  if (error != null) {
    queryParams.set('error', error);
  }
  return render(
    <MemoryRouter>
      <TopMessage />
    </MemoryRouter>
  );
}

describe('TopMessage', () => {
  it('maps google_signin_failed to mapped copy', () => {
    renderWithError('google_signin_failed');
    expect(
      screen.getByText(
        "Couldn't sign you in with Google. Try again, or use your email below."
      )
    ).toBeInTheDocument();
  });

  it('maps notion_cancelled to mapped copy', () => {
    renderWithError('notion_cancelled');
    expect(
      screen.getByText(
        "Couldn't sign you in with Notion. Try again, or use your email below."
      )
    ).toBeInTheDocument();
  });

  it.each([
    ['google_email_invalid', 'Google'],
    ['microsoft_email_invalid', 'Microsoft'],
    ['apple_email_invalid', 'Apple'],
    ['notion_email_invalid', 'Notion'],
  ])(
    'tells a %s sign-up without an email address to use email instead',
    (code, provider) => {
      renderWithError(code);
      expect(
        screen.getByText(
          `Your ${provider} account didn't give us an email address. Sign up with your email below instead.`
        )
      ).toBeInTheDocument();
    }
  );

  it('points a Notion sign-in with an unconfirmed address to the email link', () => {
    renderWithError('notion_email_unverified');
    expect(
      screen.getByText(
        "Notion hasn't confirmed this email address, so we can't sign you in with Notion. Use the email link below instead."
      )
    ).toBeInTheDocument();
  });

  it.each([
    [
      'google_signin_expired',
      'That Google sign-in timed out or was already used. Try again, or use your email below.',
    ],
    [
      'microsoft_signin_expired',
      'That Microsoft sign-in timed out or was already used. Try again, or use your email below.',
    ],
    [
      'notion_signin_expired',
      'That Notion sign-in timed out or was already used. Try again, or use your email below.',
    ],
  ])(
    'tells a visitor back from %s to sign in again or use email',
    (error, copy) => {
      renderWithError(error);
      expect(screen.getByText(copy)).toBeInTheDocument();
    }
  );

  it.each(['toString', 'constructor', '__proto__'])(
    'shows the generic message for the inherited property name %s',
    (error) => {
      renderWithError(error);
      expect(
        screen.getByText(
          "Couldn't sign you in. Try again, or use your email below."
        )
      ).toBeInTheDocument();
    }
  );

  it('shows a generic message for an unknown error code instead of echoing it', () => {
    renderWithError('<script>alert(1)</script>');
    expect(
      screen.getByText(
        "Couldn't sign you in. Try again, or use your email below."
      )
    ).toBeInTheDocument();
    expect(
      screen.queryByText('<script>alert(1)</script>')
    ).not.toBeInTheDocument();
  });

  it('renders nothing when there is no error or verified param', () => {
    const { container } = renderWithError(null);
    expect(container).toBeEmptyDOMElement();
  });
});

function renderWithVerifyError(verifyError: string) {
  queryParams.clear();
  queryParams.set('verify_error', verifyError);
  return render(
    <MemoryRouter>
      <TopMessage />
    </MemoryRouter>
  );
}

describe('TopMessage after an email confirmation link that did not work', () => {
  it('tells a visitor whose link expired or was already used to sign in', () => {
    renderWithVerifyError('expired');
    expect(
      screen.getByText(
        'This link has expired or was already used. Sign in to continue.'
      )
    ).toBeInTheDocument();
  });

  it.each(['<script>alert(1)</script>', 'toString', '__proto__', ''])(
    'shows the general message for the unknown value %j without echoing it',
    (verifyError) => {
      renderWithVerifyError(verifyError);
      expect(
        screen.getByText("This link didn't work. Sign in to continue.")
      ).toBeInTheDocument();
      expect(
        screen.queryByText('<script>alert(1)</script>')
      ).not.toBeInTheDocument();
    }
  );
});
