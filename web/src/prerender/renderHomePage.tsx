import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import i18n from 'i18next';
import { CookiesProvider } from 'react-cookie';
import { renderToStaticMarkup } from 'react-dom/server';
import { HelmetProvider } from 'react-helmet-async';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { createI18nInitOptions } from '../lib/i18n';
import HomePage from '../pages/HomePage';

export async function renderHomePage(): Promise<string> {
  const english = i18n.createInstance();
  await english
    .use(initReactI18next)
    .init({ ...createI18nInitOptions(), lng: 'en' });

  return renderToStaticMarkup(
    <I18nextProvider i18n={english}>
      <HelmetProvider>
        <CookiesProvider>
          <QueryClientProvider client={new QueryClient()}>
            <MemoryRouter initialEntries={['/']}>
              <HomePage setErrorMessage={() => {}} isLoggedIn={false} />
            </MemoryRouter>
          </QueryClientProvider>
        </CookiesProvider>
      </HelmetProvider>
    </I18nextProvider>
  );
}
