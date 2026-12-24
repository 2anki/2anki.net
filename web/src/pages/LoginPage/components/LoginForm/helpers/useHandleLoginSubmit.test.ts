// @vitest-environment jsdom
import { renderHook, act } from '@testing-library/react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { useHandleLoginSubmit } from './useHandleLoginSubmit';

const mockLogin = vi.fn();

vi.mock('../../../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({
    login: mockLogin,
  }),
}));

vi.mock('../../../../../lib/data_layer/userPreferencesSync', () => ({
  migrateToServer: vi.fn().mockResolvedValue(undefined),
  hydrateFromServer: vi.fn().mockResolvedValue(undefined),
}));

const originalLocation = globalThis.location;

function setSearchParams(search: string) {
  Object.defineProperty(globalThis, 'location', {
    value: { ...originalLocation, search, href: '' },
    writable: true,
    configurable: true,
  });
}

const fakeSubmitEvent = {
  preventDefault: vi.fn(),
  currentTarget: document.createElement('form'),
} as unknown as React.FormEvent<HTMLFormElement>;

beforeEach(() => {
  mockLogin.mockReset();
  Object.defineProperty(globalThis, 'location', {
    value: { search: '', href: '' },
    writable: true,
    configurable: true,
  });
});

afterEach(() => {
  Object.defineProperty(globalThis, 'location', {
    value: originalLocation,
    writable: true,
    configurable: true,
  });
});

describe('useHandleLoginSubmit session cookie', () => {
  afterEach(() => {
    document.cookie = 'token=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  });

  it('leaves the session to the HttpOnly cookie the server set, never copying the token into a page-readable one', async () => {
    mockLogin.mockResolvedValue({
      status: 200,
      json: () => Promise.resolve({ token: 'tok', redirect: '/notion' }),
    });

    const { result } = renderHook(() => useHandleLoginSubmit(vi.fn()));

    await act(async () => {
      await result.current.onSubmit(fakeSubmitEvent);
    });

    expect(document.cookie).not.toContain('token=');
    expect(globalThis.location.href).toBe('/notion');
  });
});

describe('useHandleLoginSubmit redirect behavior', () => {
  it('uses server redirect when no URL ?redirect= param', async () => {
    mockLogin.mockResolvedValue({
      status: 200,
      json: () => Promise.resolve({ token: 'tok', redirect: '/notion' }),
    });

    const { result } = renderHook(() => useHandleLoginSubmit(vi.fn()));

    await act(async () => {
      await result.current.onSubmit(fakeSubmitEvent);
    });

    expect(globalThis.location.href).toBe('/notion');
  });

  it('uses URL ?redirect= as fallback when server response has no redirect', async () => {
    setSearchParams('?redirect=%2Fcard-options');
    mockLogin.mockResolvedValue({
      status: 200,
      json: () => Promise.resolve({ token: 'tok' }),
    });

    const { result } = renderHook(() => useHandleLoginSubmit(vi.fn()));

    await act(async () => {
      await result.current.onSubmit(fakeSubmitEvent);
    });

    expect(globalThis.location.href).toBe('/card-options');
  });

  it('lands on the unfiltered search page when nothing names a redirect', async () => {
    mockLogin.mockResolvedValue({
      status: 200,
      json: () => Promise.resolve({ token: 'tok' }),
    });

    const { result } = renderHook(() => useHandleLoginSubmit(vi.fn()));

    await act(async () => {
      await result.current.onSubmit(fakeSubmitEvent);
    });

    expect(globalThis.location.href).toBe('/search');
  });

  it('prefers server redirect over URL ?redirect= when server provides one', async () => {
    setSearchParams('?redirect=%2Fcard-options');
    mockLogin.mockResolvedValue({
      status: 200,
      json: () => Promise.resolve({ token: 'tok', redirect: '/notion' }),
    });

    const { result } = renderHook(() => useHandleLoginSubmit(vi.fn()));

    await act(async () => {
      await result.current.onSubmit(fakeSubmitEvent);
    });

    expect(globalThis.location.href).toBe('/notion');
  });

  it('rejects open-redirect attempts from URL ?redirect= param', async () => {
    setSearchParams('?redirect=%2F%2Fevil.com');
    mockLogin.mockResolvedValue({
      status: 200,
      json: () => Promise.resolve({ token: 'tok' }),
    });

    const { result } = renderHook(() => useHandleLoginSubmit(vi.fn()));

    await act(async () => {
      await result.current.onSubmit(fakeSubmitEvent);
    });

    expect(globalThis.location.href).not.toBe('//evil.com');
  });

  it('lands on the connector authorize URL the server returns, query intact', async () => {
    const authorizeUrl =
      '/mcp/authorize?response_type=code&client_id=c1&redirect_uri=https%3A%2F%2Fchatgpt.com%2Fcb&state=s1&code_challenge=abc&code_challenge_method=S256';
    setSearchParams(`?redirect=${encodeURIComponent(authorizeUrl)}`);
    mockLogin.mockResolvedValue({
      status: 200,
      json: () => Promise.resolve({ token: 'tok', redirect: authorizeUrl }),
    });

    const { result } = renderHook(() => useHandleLoginSubmit(vi.fn()));

    await act(async () => {
      await result.current.onSubmit(fakeSubmitEvent);
    });

    expect(globalThis.location.href).toBe(authorizeUrl);
  });

  it('falls back to an authorize URL in ?redirect= whose query holds a raw https://', async () => {
    const authorizeUrl =
      '/mcp/authorize?client_id=c1&redirect_uri=https://chatgpt.com/cb&state=s1';
    setSearchParams(`?redirect=${encodeURIComponent(authorizeUrl)}`);
    mockLogin.mockResolvedValue({
      status: 200,
      json: () => Promise.resolve({ token: 'tok' }),
    });

    const { result } = renderHook(() => useHandleLoginSubmit(vi.fn()));

    await act(async () => {
      await result.current.onSubmit(fakeSubmitEvent);
    });

    expect(globalThis.location.href).toBe(authorizeUrl);
  });

  it('rejects a backslash open redirect in URL ?redirect= param', async () => {
    setSearchParams('?redirect=%2F%5Cevil.com');
    mockLogin.mockResolvedValue({
      status: 200,
      json: () => Promise.resolve({ token: 'tok' }),
    });

    const { result } = renderHook(() => useHandleLoginSubmit(vi.fn()));

    await act(async () => {
      await result.current.onSubmit(fakeSubmitEvent);
    });

    expect(globalThis.location.href).toBe('/search');
  });

  it('rejects javascript: scheme in URL ?redirect= param', async () => {
    setSearchParams('?redirect=javascript%3Aalert(1)');
    mockLogin.mockResolvedValue({
      status: 200,
      json: () => Promise.resolve({ token: 'tok' }),
    });

    const { result } = renderHook(() => useHandleLoginSubmit(vi.fn()));

    await act(async () => {
      await result.current.onSubmit(fakeSubmitEvent);
    });

    expect(globalThis.location.href).not.toContain('javascript:');
  });
});

describe('useHandleLoginSubmit wrong-password hints', () => {
  const submitWithHint = async (hint?: string) => {
    mockLogin.mockResolvedValue({
      status: 401,
      json: () =>
        Promise.resolve({ message: 'Wrong email or password.', hint }),
    });
    const onError = vi.fn();
    const { result } = renderHook(() => useHandleLoginSubmit(onError));

    await act(async () => {
      await result.current.onSubmit(fakeSubmitEvent);
    });

    return (onError.mock.calls[0][0] as Error).message;
  };

  it.each(['password_retired', 'google', 'toString'])(
    'says only wrong email or password when an older server sends the hint %s',
    async (hint) => {
      await expect(submitWithHint(hint)).resolves.toBe(
        'Wrong email or password. Try again, reset your password, or send a login link.'
      );
    }
  );

  it('says only wrong email or password without a hint', async () => {
    await expect(submitWithHint()).resolves.toBe(
      'Wrong email or password. Try again, reset your password, or send a login link.'
    );
  });
});

describe('useHandleLoginSubmit throttled sign-in', () => {
  it('tells a throttled learner to wait or send a login link, not that the password was wrong', async () => {
    mockLogin.mockResolvedValue({
      status: 429,
      json: () =>
        Promise.resolve({
          message: 'Too many sign-in attempts.',
          code: 'rate_limited',
        }),
    });
    const onError = vi.fn();
    const { result } = renderHook(() => useHandleLoginSubmit(onError));

    await act(async () => {
      await result.current.onSubmit(fakeSubmitEvent);
    });

    expect((onError.mock.calls[0][0] as Error).message).toBe(
      'Too many sign-in attempts. Try again in 15 minutes, or send a login link instead.'
    );
    expect(result.current.loading).toBe(false);
  });
});
