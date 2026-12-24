import { test, expect } from '@playwright/test';

test.describe('login-loop prevention', () => {
  test('renders the login form for a stale HttpOnly token cookie without looping', async ({
    page,
    context,
  }) => {
    await context.addCookies([
      {
        name: 'token',
        value: 'stale-jwt-token',
        domain: 'localhost',
        path: '/',
        httpOnly: true,
        secure: false,
        sameSite: 'Lax',
      },
    ]);

    await page.goto('/login');

    await expect(page.locator('h1')).toContainText('Log in', {
      timeout: 10_000,
    });

    await page.waitForLoadState('networkidle');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.locator('h1')).toContainText('Log in');
  });
});
