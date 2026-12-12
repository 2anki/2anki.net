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

describe('UnsubscribedPage', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('confirms the unsubscribe and says which mail still arrives', async () => {
    renderAt('/unsubscribed');

    expect(
      await screen.findByRole('heading', { name: "You're unsubscribed" })
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Emails you ask for, like sign-in links, still arrive/)
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to 2anki' })).toHaveAttribute(
      'href',
      '/'
    );
  });

  it('says a link that matched no email no longer works and names support', async () => {
    renderAt('/unsubscribed?link=invalid');

    expect(
      await screen.findByRole('heading', {
        name: 'This unsubscribe link no longer works',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Email support@2anki.net' })
    ).toHaveAttribute('href', 'mailto:support@2anki.net');
  });

  it('answers in the language of the recipient account', async () => {
    renderAt('/unsubscribed?lang=de');

    expect(
      await screen.findByRole('heading', { name: 'Du bist abgemeldet' })
    ).toBeInTheDocument();
  });

  it('marks the page with the recipient language so screen readers pick the right voice', async () => {
    renderAt('/unsubscribed?lang=de');

    const heading = await screen.findByRole('heading', {
      name: 'Du bist abgemeldet',
    });
    expect(heading.closest('[lang]')).toHaveAttribute('lang', 'de');
  });

  it('leaves the language attribute off when the link carries no language', async () => {
    const { container } = renderAt('/unsubscribed');

    await screen.findByRole('heading', { name: "You're unsubscribed" });
    expect(container.querySelector('[lang]')).toBeNull();
  });

  it('falls back to the visitor language for a language 2anki does not ship', async () => {
    renderAt('/unsubscribed?lang=xx');

    expect(
      await screen.findByRole('heading', { name: "You're unsubscribed" })
    ).toBeInTheDocument();
  });
});
