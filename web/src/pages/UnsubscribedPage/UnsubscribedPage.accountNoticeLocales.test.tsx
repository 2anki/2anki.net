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

const accountNoticeByLocale: Array<[string, RegExp]> = [
  ['de', /Hinweise zu deinem Konto/],
  [
    'en',
    /Account notices, like a warning before an inactive account is deleted/,
  ],
  ['es', /Los avisos sobre tu cuenta/],
  ['fr', /Les avis sur ton compte/],
  ['it', /Gli avvisi sul tuo account/],
  ['ja', /アカウントに関する通知は引き続き届きます/],
  ['nl', /Meldingen over je account/],
  ['pl', /Powiadomienia o koncie/],
  ['pt', /Avisos sobre a sua conta/],
  ['ru', /Уведомления об аккаунте/],
  ['zh', /账户通知（例如账户长期未使用将被删除前的提醒）也仍会送达/],
  ['ar', /وستظل تصلك إشعارات الحساب، مثل التحذير قبل حذف حساب غير نشط/],
];

describe('UnsubscribedPage account notice in every locale', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each(accountNoticeByLocale)(
    'tells an unsubscribed %s reader that account notices still arrive',
    async (lng, accountNotice) => {
      await i18n.changeLanguage(lng);
      renderAt('/unsubscribed');

      expect(await screen.findByText(accountNotice)).toBeInTheDocument();
    }
  );
});
