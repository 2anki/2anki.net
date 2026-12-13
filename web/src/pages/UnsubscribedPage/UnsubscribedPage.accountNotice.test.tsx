import { Suspense } from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../../lib/i18n';
import UnsubscribedPage from './UnsubscribedPage';

function renderAt(path: string) {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[path]}>
        <Suspense fallback={null}>
          <UnsubscribedPage />
        </Suspense>
      </MemoryRouter>
    </HelmetProvider>
  );
}

describe('UnsubscribedPage account notice', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('tells an unsubscribed person the inactive account warning still arrives', async () => {
    renderAt('/unsubscribed');

    expect(
      await screen.findByText(
        /Account notices, like a warning before an inactive account is deleted, still arrive/
      )
    ).toBeInTheDocument();
  });
});
