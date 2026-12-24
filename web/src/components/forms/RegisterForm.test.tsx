import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import RegisterForm from './RegisterForm';
import { mockDevice } from '../../test/mockDevice';
import { forgetNoticesShownThisLoad } from '../../lib/analytics/trackNoticeOncePerLoad';
import { UserNotice } from '../../lib/errors/UserNotice';
import authStyles from '../../styles/auth.module.css';
import pageStyles from '../AuthPageBackground/authForm.module.css';

const registerMock = vi.fn();

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    register: registerMock,
  }),
}));

const trackMock = vi.fn();
vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => trackMock(...args),
}));

function fillAndSubmit() {
  fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), {
    target: { value: 'taken@example.com' },
  });
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'supersecret' },
  });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
}

function renderForm(redirect?: string, setErrorMessage = vi.fn()) {
  render(
    <MemoryRouter initialEntries={['/register']}>
      <RegisterForm
        setErrorMessage={setErrorMessage}
        redirect={redirect ?? null}
      />
    </MemoryRouter>
  );
  return setErrorMessage;
}

describe('RegisterForm', () => {
  beforeEach(() => {
    registerMock.mockReset();
    trackMock.mockClear();
    localStorage.clear();
    globalThis.sessionStorage.clear();
  });

  it('tracks signup_completed once with method email on a successful registration', async () => {
    registerMock.mockResolvedValue({ status: 200 });

    renderForm();
    fillAndSubmit();

    await waitFor(() => {
      expect(trackMock).toHaveBeenCalledWith('signup_completed', {
        method: 'email',
      });
    });
    expect(
      trackMock.mock.calls.filter(([name]) => name === 'signup_completed')
    ).toHaveLength(1);
  });

  it('clears the upload card sign-up origin once an email sign-up from the card completes, tagging that sign-up', async () => {
    registerMock.mockResolvedValue({ status: 200 });
    globalThis.sessionStorage.setItem(
      '2anki-ai-gift-signup-origin',
      'upload_card_ai'
    );

    render(
      <MemoryRouter initialEntries={['/']}>
        <RegisterForm setErrorMessage={vi.fn()} eventOrigin="upload_card_ai" />
      </MemoryRouter>
    );
    fillAndSubmit();

    await waitFor(() => {
      expect(trackMock).toHaveBeenCalledWith('signup_completed', {
        method: 'email',
        signup_origin: 'upload_card_ai',
      });
    });
    expect(
      globalThis.sessionStorage.getItem('2anki-ai-gift-signup-origin')
    ).toBeNull();
  });

  describe('post-signup destination', () => {
    let hrefValue: string;

    beforeEach(() => {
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

    it('lands a new signup with no redirect on the upload page', async () => {
      registerMock.mockResolvedValue({ status: 200 });

      renderForm();
      fillAndSubmit();

      await waitFor(() => expect(hrefValue).toBe('/upload/'));
    });

    it('honors an explicit redirect over the upload default', async () => {
      registerMock.mockResolvedValue({ status: 200 });

      renderForm('/pricing');
      fillAndSubmit();

      await waitFor(() => expect(hrefValue).toBe('/pricing'));
    });

    it('returns a new signup to the connector plans page marked as a return', async () => {
      registerMock.mockResolvedValue({ status: 200 });

      renderForm('/pricing?ref=mcp&k=partial&a=b&held_until=2026-11-25');
      fillAndSubmit();

      await waitFor(() =>
        expect(hrefValue).toBe(
          '/pricing?ref=mcp&k=partial&a=b&held_until=2026-11-25&r=1'
        )
      );
    });

    it('returns a new signup to the connector authorize URL, query intact', async () => {
      registerMock.mockResolvedValue({ status: 200 });
      const authorizeUrl =
        '/mcp/authorize?client_id=c1&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fcb&state=s1';

      renderForm(authorizeUrl);
      fillAndSubmit();

      await waitFor(() => expect(hrefValue).toBe(authorizeUrl));
    });

    it.each(['//evil.com', '/\\evil.com', 'https://evil.com'])(
      'ignores the unsafe redirect %s and lands on the upload page',
      async (unsafe) => {
        registerMock.mockResolvedValue({ status: 200 });

        renderForm(unsafe);
        fillAndSubmit();

        await waitFor(() => expect(hrefValue).toBe('/upload/'));
      }
    );
  });

  it('fires signup_started once with method email on mount', () => {
    registerMock.mockResolvedValue({ status: 200 });

    renderForm();

    expect(
      trackMock.mock.calls.filter(([name]) => name === 'signup_started')
    ).toEqual([['signup_started', { method: 'email' }]]);
  });

  it.each([
    ['Google', 'google'],
    ['Notion', 'notion'],
    ['Microsoft', 'microsoft'],
    ['Apple', 'apple'],
  ])(
    'fires signup_started once with method %s when the OAuth button is clicked',
    (label, method) => {
      renderForm();
      trackMock.mockClear();

      const link = screen.getByText(label).closest('a');
      expect(link).not.toBeNull();
      fireEvent.click(link as HTMLElement);

      expect(
        trackMock.mock.calls.filter(([name]) => name === 'signup_started')
      ).toEqual([['signup_started', { method }]]);
    }
  );

  describe('provider sign-in return target', () => {
    const providers = [
      ['Google', '/api/users/auth/google/init'],
      ['Notion', '/api/users/auth/notion/init'],
      ['Microsoft', '/api/users/auth/microsoft/init'],
      ['Apple', '/api/users/auth/apple/init'],
    ];

    const providerInit = (label: string) =>
      new URL(
        screen.getByText(label).closest('a')?.getAttribute('href') ?? '',
        'https://2anki.net'
      );

    it.each(providers)(
      'carries the page redirect to the %s sign-in',
      (label, initPath) => {
        renderForm('/card-options');

        const init = providerInit(label);

        expect(init.pathname).toBe(initPath);
        expect(init.searchParams.get('redirect')).toBe('/card-options');
      }
    );

    it.each(providers)(
      'sends the %s sign-in no redirect when the page has none',
      (label, initPath) => {
        renderForm();

        const init = providerInit(label);

        expect(init.pathname).toBe(initPath);
        expect(init.search).toBe('');
      }
    );

    it.each(providers)(
      'drops a redirect that is not a relative path from the %s sign-in',
      (label) => {
        renderForm('https://evil.com/card-options');

        expect(providerInit(label).search).toBe('');
      }
    );
  });

  it.each([
    [400, 'An account with this email already exists.', 'account_exists'],
    [400, 'Invalid user data. Required email and password!', 'validation'],
    [422, 'Invalid user data. Required email and password!', 'validation'],
    [429, 'Too many requests. Slow down.', 'rate_limited'],
    [500, 'Internal server error', 'server'],
    [503, 'Service unavailable', 'server'],
    [403, 'Forbidden', 'other'],
  ])(
    'fires signup_failed with status %s classified as reason %s',
    async (status, message, reason) => {
      registerMock.mockResolvedValue({
        status,
        json: () => Promise.resolve({ message }),
      });

      renderForm();
      fillAndSubmit();

      await waitFor(() => {
        expect(trackMock).toHaveBeenCalledWith('signup_failed', {
          method: 'email',
          status,
          reason,
          attempts: 1,
        });
      });
    }
  );

  it('fires signup_failed with reason network and the thrown cause when both attempts throw', async () => {
    registerMock.mockRejectedValue(new TypeError('Load failed'));

    renderForm();
    fillAndSubmit();

    await waitFor(
      () => {
        expect(trackMock).toHaveBeenCalledWith('signup_failed', {
          method: 'email',
          reason: 'network',
          cause: 'Load failed',
          attempts: 2,
        });
      },
      { timeout: 3000 }
    );
    expect(registerMock).toHaveBeenCalledTimes(2);
  });

  it('retries once when the request throws and shows the account-exists CTA from the retry', async () => {
    registerMock
      .mockRejectedValueOnce(new TypeError('Load failed'))
      .mockResolvedValueOnce({
        status: 400,
        json: () =>
          Promise.resolve({
            message:
              'An account with this email already exists. Try logging in instead.',
          }),
      });

    const setErrorMessage = renderForm();
    fillAndSubmit();

    const alert = await screen.findByRole('alert', undefined, {
      timeout: 3000,
    });
    expect(alert).toHaveTextContent(
      'This email already has an account — log in or reset your password.'
    );
    expect(
      within(alert).getByRole('link', { name: 'Reset password' })
    ).toHaveAttribute('href', '/forgot');
    expect(trackMock).toHaveBeenCalledWith('signup_failed', {
      method: 'email',
      status: 400,
      reason: 'account_exists',
      attempts: 2,
    });
    expect(trackMock).not.toHaveBeenCalledWith(
      'signup_failed',
      expect.objectContaining({ reason: 'network' })
    );
    expect(setErrorMessage).not.toHaveBeenCalled();
  });

  it('does not fire signup_failed on a successful registration', async () => {
    registerMock.mockResolvedValue({ status: 200 });

    renderForm();
    fillAndSubmit();

    await waitFor(() => {
      expect(trackMock).toHaveBeenCalledWith('signup_completed', {
        method: 'email',
      });
    });
    expect(
      trackMock.mock.calls.filter(([name]) => name === 'signup_failed')
    ).toHaveLength(0);
  });

  it('sets the signup dedup flag so the upload page does not re-fire', async () => {
    registerMock.mockResolvedValue({ status: 200 });

    renderForm();
    fillAndSubmit();

    await waitFor(() => {
      expect(
        globalThis.sessionStorage.getItem('signup_completed_tracked')
      ).toBe('1');
    });
  });

  it('does not track signup_completed when the account already exists', async () => {
    registerMock.mockResolvedValue({
      status: 400,
      json: () =>
        Promise.resolve({
          message:
            'An account with this email already exists. Try logging in instead.',
        }),
    });

    renderForm();
    fillAndSubmit();

    await waitFor(() => {
      expect(registerMock).toHaveBeenCalled();
    });
    expect(trackMock).not.toHaveBeenCalledWith('signup_completed', {
      method: 'email',
    });
  });

  it('shows a recovery CTA with log in and reset password links when the account already exists', async () => {
    registerMock.mockResolvedValue({
      status: 400,
      json: () =>
        Promise.resolve({
          message:
            'An account with this email already exists. Try logging in instead.',
        }),
    });

    renderForm('/pricing');
    fillAndSubmit();

    const recovery = await screen.findByRole('alert');
    const logIn = within(recovery).getByRole('link', { name: 'Log in' });
    expect(logIn).toHaveAttribute('href', '/login?redirect=%2Fpricing');

    const reset = within(recovery).getByRole('link', {
      name: 'Reset password',
    });
    expect(reset).toHaveAttribute('href', '/forgot');
  });

  it('does not show the recovery CTA on a generic failure', async () => {
    registerMock.mockResolvedValue({
      status: 400,
      json: () =>
        Promise.resolve({
          message: 'Invalid user data. Required email and password!',
        }),
    });

    renderForm();
    fillAndSubmit();

    await waitFor(() => {
      expect(registerMock).toHaveBeenCalled();
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Reset password' })
    ).not.toBeInTheDocument();
  });

  it('wraps an intentional backend notice in UserNotice so it shows without being reported', async () => {
    const notice = 'An account with this email is linked to Google sign-in.';
    registerMock.mockResolvedValue({
      status: 400,
      json: () => Promise.resolve({ message: notice }),
    });

    const setErrorMessage = renderForm();
    fillAndSubmit();

    await waitFor(() => {
      expect(setErrorMessage).toHaveBeenCalled();
    });
    const arg = setErrorMessage.mock.calls[0][0] as UserNotice;
    expect(arg).toBeInstanceOf(UserNotice);
    expect(arg.message).toBe(notice);
  });

  it('shows a connection notice with a log-in link instead of the generic error when both attempts throw', async () => {
    registerMock.mockRejectedValue(new TypeError('Failed to fetch'));

    const setErrorMessage = renderForm('/upload');
    fillAndSubmit();

    const alert = await screen.findByRole('alert', undefined, {
      timeout: 3000,
    });
    expect(alert).toHaveTextContent(
      "Couldn't reach 2anki.net. Check your connection and try again. If you already have an account, log in instead."
    );
    expect(within(alert).getByRole('link', { name: 'Log in' })).toHaveAttribute(
      'href',
      '/login?redirect=%2Fupload'
    );
    expect(setErrorMessage).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'Create account' })
    ).not.toBeDisabled();
  });

  it('passes a generic backend failure through as a plain message', async () => {
    registerMock.mockResolvedValue({
      status: 400,
      json: () =>
        Promise.resolve({
          message: 'Invalid user data. Required email and password!',
        }),
    });

    const setErrorMessage = renderForm();
    fillAndSubmit();

    await waitFor(() => {
      expect(setErrorMessage).toHaveBeenCalledWith(
        'Invalid user data. Required email and password!'
      );
    });
  });

  describe('layout variants', () => {
    function providerGrid() {
      return screen.getByText('Google').closest('a')?.parentElement;
    }

    it('keeps the inline sign-up inside gates without a page title, subhead or page wrapper', () => {
      const { container } = render(
        <MemoryRouter initialEntries={['/upload']}>
          <RegisterForm
            setErrorMessage={vi.fn()}
            redirect="/upload"
            variant="inline"
          />
        </MemoryRouter>
      );

      expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
      expect(screen.queryByText(/cards a month/)).toBeNull();
      expect(providerGrid()).toHaveClass(authStyles.oauthGrid);
      expect(providerGrid()).not.toHaveClass(pageStyles.providers);
      expect(container.querySelector('.' + pageStyles.form)).toBeNull();
    });

    it('gives the sign-up page its title, subhead and provider grid', () => {
      const { container } = render(
        <MemoryRouter initialEntries={['/register']}>
          <RegisterForm setErrorMessage={vi.fn()} redirect={null} />
        </MemoryRouter>
      );

      expect(screen.getByRole('heading', { level: 1 })).toHaveClass(
        pageStyles.title
      );
      expect(providerGrid()).toHaveClass(pageStyles.providers);
      expect(container.firstElementChild).toHaveClass(pageStyles.form);
    });
  });

  describe('email shape', () => {
    const INVALID_EMAIL_MESSAGE =
      'Enter a full email address, like name@example.com.';

    function submitWith(email: string) {
      fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), {
        target: { value: email },
      });
      fireEvent.change(screen.getByLabelText('Password'), {
        target: { value: 'supersecret' },
      });
      fireEvent.click(screen.getByRole('checkbox'));
      fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    }

    function renderInline(setErrorMessage = vi.fn()) {
      render(
        <MemoryRouter initialEntries={['/upload']}>
          <RegisterForm
            setErrorMessage={setErrorMessage}
            redirect="/upload"
            variant="inline"
          />
        </MemoryRouter>
      );
      return setErrorMessage;
    }

    it.each(['4791234567', 'studyhard', 'name@gmail', 'a@b@example.com'])(
      'refuses %s inline in the embedded form without sending it',
      async (email) => {
        const setErrorMessage = renderInline();

        submitWith(email);

        expect(await screen.findByText(INVALID_EMAIL_MESSAGE)).toBeVisible();
        expect(screen.getByRole('textbox', { name: 'Email' })).toHaveAttribute(
          'aria-invalid',
          'true'
        );
        expect(registerMock).not.toHaveBeenCalled();
        expect(setErrorMessage).not.toHaveBeenCalled();
        expect(trackMock).toHaveBeenCalledWith('signup_failed', {
          method: 'email',
          reason: 'invalid_email',
          attempts: 0,
        });
      }
    );

    it('refuses a domain with no dot on the register page, which the browser email type lets through', async () => {
      renderForm();

      submitWith('name@gmail');

      expect(
        await screen.findByText(INVALID_EMAIL_MESSAGE)
      ).toBeInTheDocument();
      expect(registerMock).not.toHaveBeenCalled();
    });

    it('sends a valid address with surrounding spaces', async () => {
      registerMock.mockResolvedValue({ status: 200 });
      renderInline();

      submitWith('  learner@example.com ');

      await waitFor(() => {
        expect(registerMock).toHaveBeenCalledWith(
          '',
          'learner@example.com',
          'supersecret',
          null
        );
      });
      expect(screen.queryByText(INVALID_EMAIL_MESSAGE)).toBeNull();
    });

    it('clears the refusal once the address is edited', async () => {
      renderInline();
      submitWith('4791234567');
      await screen.findByText(INVALID_EMAIL_MESSAGE);

      fireEvent.change(screen.getByRole('textbox', { name: 'Email' }), {
        target: { value: 'learner@example.com' },
      });

      expect(screen.queryByText(INVALID_EMAIL_MESSAGE)).toBeNull();
      expect(
        screen.getByRole('textbox', { name: 'Email' })
      ).not.toHaveAttribute('aria-invalid');
    });

    it('shows the server refusal inline instead of a generic error', async () => {
      registerMock.mockResolvedValue({
        status: 400,
        json: () =>
          Promise.resolve({
            message: INVALID_EMAIL_MESSAGE,
            code: 'invalid_email',
          }),
      });
      const setErrorMessage = renderForm();

      fillAndSubmit();

      expect(
        await screen.findByText(INVALID_EMAIL_MESSAGE)
      ).toBeInTheDocument();
      expect(setErrorMessage).not.toHaveBeenCalled();
      expect(trackMock).toHaveBeenCalledWith('signup_failed', {
        method: 'email',
        status: 400,
        reason: 'invalid_email',
        attempts: 1,
      });
      expect(
        screen.getByRole('button', { name: 'Create account' })
      ).not.toBeDisabled();
    });
  });

  describe('inside an in-app browser', () => {
    const NOTICE = /Google sign-in doesn't work in this app's built-in browser/;
    let restoreDevice = () => {};

    beforeEach(() => {
      forgetNoticesShownThisLoad();
    });

    afterEach(() => {
      restoreDevice();
    });

    it.each(['page', 'inline'] as const)(
      'explains Google sign-in above the providers in the %s form',
      (variant) => {
        restoreDevice = mockDevice('androidWebview');
        render(
          <MemoryRouter initialEntries={['/register']}>
            <RegisterForm
              setErrorMessage={vi.fn()}
              redirect="/card-options"
              variant={variant}
            />
          </MemoryRouter>
        );

        const notice = screen.getByText(NOTICE);
        const google = screen.getByText('Google').closest('a') as HTMLElement;
        expect(
          notice.compareDocumentPosition(google) &
            Node.DOCUMENT_POSITION_FOLLOWING
        ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
        expect(google).toHaveAttribute(
          'href',
          '/api/users/auth/google/init?redirect=%2Fcard-options'
        );
        expect(trackMock).toHaveBeenCalledWith('in_app_browser_notice_shown', {
          surface: 'register',
          platform: 'android',
        });
      }
    );

    it('shows no notice in Safari', () => {
      restoreDevice = mockDevice('iphone');
      renderForm();

      expect(screen.queryByText(NOTICE)).toBeNull();
    });
  });
  it.each(['page', 'inline'] as const)(
    'says Google sign-in is unavailable beside the Google button on the %s sign-up, which stays',
    (variant) => {
      render(
        <MemoryRouter initialEntries={['/register']}>
          <RegisterForm
            setErrorMessage={vi.fn()}
            redirect={null}
            variant={variant}
          />
        </MemoryRouter>
      );

      expect(
        screen.getByText(
          'Google sign-in isn’t working right now. Sign up with your email below, or log in with “Email me a sign-in link” if you already have an account.'
        )
      ).toBeInTheDocument();
      expect(screen.getByText('Google').closest('a')).toHaveAttribute(
        'href',
        '/api/users/auth/google/init'
      );
    }
  );
});
