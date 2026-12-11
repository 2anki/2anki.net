import { defineConfig } from '@playwright/test';
import baseConfig from './playwright.config';

const externalBaseURL = process.env.PROPERTY_BASE_URL;

export default defineConfig({
  ...baseConfig,
  testMatch: '**/*.property.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright-report-property', open: 'never' }],
  ],
  use: {
    ...baseConfig.use,
    baseURL: externalBaseURL ?? baseConfig.use?.baseURL,
    trace: 'off',
    video: 'off',
  },
  webServer: externalBaseURL == null ? baseConfig.webServer : undefined,
});
