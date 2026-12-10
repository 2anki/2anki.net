import { vi } from 'vitest';

const PRODUCTION_ORIGINS = [
  'https://2anki.net',
  'https://2anki.com',
  'https://notion.2anki.com',
  'https://dev.notion2anki.alemayhu.com',
];

const LOCAL_DEV_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:8080',
  'http://localhost:2020',
];

const loadAllowedOrigins = async () => {
  vi.resetModules();
  const { ALLOWED_ORIGINS } = await import('./constants');
  return ALLOWED_ORIGINS;
};

describe('ALLOWED_ORIGINS', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('trusts only the origins that serve the app', async () => {
    vi.stubEnv('LOCAL_DEV', '');

    expect(await loadAllowedOrigins()).toEqual(PRODUCTION_ORIGINS);
  });

  it('adds the localhost origins for local development', async () => {
    vi.stubEnv('LOCAL_DEV', 'true');

    expect(await loadAllowedOrigins()).toEqual([
      ...PRODUCTION_ORIGINS,
      ...LOCAL_DEV_ORIGINS,
    ]);
  });
});
