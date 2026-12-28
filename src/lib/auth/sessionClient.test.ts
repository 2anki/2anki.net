import {
  isAppShapedRequest,
  isSessionClient,
  sessionClientOfSignIn,
} from './sessionClient';

const APP_URLSESSION_AGENT = '2anki/42 CFNetwork/1568.200.51 Darwin/24.1.0';
const APP_WEB_VIEW_AGENT = '2anki-iOS-App/1.0 (WKWebView)';
const SAFARI_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const BROWSER_FETCH_METADATA = {
  'sec-fetch-site': 'same-origin',
  'sec-fetch-mode': 'cors',
};

describe('isAppShapedRequest', () => {
  it('accepts the app URLSession request', () => {
    expect(isAppShapedRequest({ 'user-agent': APP_URLSESSION_AGENT })).toBe(
      true
    );
  });

  it('refuses a browser request', () => {
    expect(
      isAppShapedRequest({
        'user-agent': SAFARI_AGENT,
        ...BROWSER_FETCH_METADATA,
      })
    ).toBe(false);
  });

  it('refuses the app agent when the request carries browser fetch metadata', () => {
    expect(
      isAppShapedRequest({
        'user-agent': APP_URLSESSION_AGENT,
        'sec-fetch-mode': 'cors',
      })
    ).toBe(false);
  });

  it('refuses a request with no user agent', () => {
    expect(isAppShapedRequest({})).toBe(false);
  });
});

describe('sessionClientOfSignIn', () => {
  it.each([
    ['the app URLSession sign-in', { 'user-agent': APP_URLSESSION_AGENT }],
    [
      'the app sign-in sheet',
      { 'user-agent': APP_WEB_VIEW_AGENT, ...BROWSER_FETCH_METADATA },
    ],
  ])('marks %s as app', (_name, headers) => {
    expect(sessionClientOfSignIn(headers)).toBe('app');
  });

  it.each([
    [
      'a browser sign-in',
      { 'user-agent': SAFARI_AGENT, ...BROWSER_FETCH_METADATA },
    ],
    ['a sign-in with no user agent', {}],
  ])('marks %s as web', (_name, headers) => {
    expect(sessionClientOfSignIn(headers)).toBe('web');
  });
});

describe('isSessionClient', () => {
  it.each([
    ['app', true],
    ['web', true],
    ['mcp', false],
    [undefined, false],
  ])('%s is a session client: %s', (value, expected) => {
    expect(isSessionClient(value)).toBe(expected);
  });
});
