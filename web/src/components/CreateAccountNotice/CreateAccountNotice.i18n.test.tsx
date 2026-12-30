import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import i18n from '../../lib/i18n';
import type { SupportedLanguage } from '../../lib/i18n/supportedLanguages';
import { CreateAccountNotice } from './CreateAccountNotice';

describe('CreateAccountNotice kept-deck headline in every locale', () => {
  const BEFORE_CLOSING_THE_BROWSER: Record<SupportedLanguage, RegExp> = {
    en: /before you close this browser/,
    de: /bevor du diesen Browser schließt/,
    es: /antes de cerrar este navegador/,
    fr: /avant de fermer ce navigateur/,
    it: /prima di chiudere questo browser/,
    ja: /このブラウザを閉じる前に/,
    nl: /voordat je deze browser sluit/,
    pl: /zanim zamkniesz tę przeglądarkę/,
    pt: /antes de fechar este navegador/,
    ru: /до того, как закроешь этот браузер/,
    zh: /关闭此浏览器之前/,
    ar: /قبل إغلاق هذا المتصفح/,
  };
  const PROMISES_A_DAY =
    /day|24|Tag|día|jour|giorno|1日|dag|dob|dia|сут|天|小时|يوم|ساعة/i;

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each(Object.entries(BEFORE_CLOSING_THE_BROWSER))(
    'asks for sign-up before this browser closes and promises no day, in %s',
    async (lang, beforeClosing) => {
      await i18n.changeLanguage(lang);
      const headline = i18n.t('createAccount.keptHeadline', { ns: 'account' });

      expect(headline).toMatch(beforeClosing);
      expect(headline).not.toMatch(PROMISES_A_DAY);
    }
  );
});

describe('CreateAccountNotice in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('renders the headline and CTA in German', () => {
    render(
      <MemoryRouter>
        <CreateAccountNotice />
      </MemoryRouter>
    );
    expect(
      screen.getByText('Dieser Stapel existiert nur auf diesem Gerät')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Kostenloses Konto erstellen' })
    ).toBeInTheDocument();
  });

  it('renders the kept-deck CTA in German', () => {
    render(
      <MemoryRouter>
        <CreateAccountNotice keptForAccount />
      </MemoryRouter>
    );
    expect(
      screen.getByRole('link', { name: 'Stapel sichern, kostenlos' })
    ).toBeInTheDocument();
  });

  it('asks for sign-up before this browser closes, in German', () => {
    render(
      <MemoryRouter>
        <CreateAccountNotice keptForAccount />
      </MemoryRouter>
    );
    expect(
      screen.getAllByText(/bevor du diesen Browser schließt/)
    ).toHaveLength(2);
  });
});
