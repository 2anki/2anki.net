import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { track } from '../../lib/analytics/track';
import { get2ankiApi } from '../../lib/backend/get2ankiApi';
import { getVisibleText } from '../../lib/text/getVisibleText';
import {
  getPlanUnlock,
  PlanUnlockMethod,
} from '../../lib/backend/getPlanUnlock';
import { WithAppleLink } from '../forms/WithAppleLink';
import { WithGoogleLink } from '../forms/WithGoogleLink';
import { InAppBrowserNotice } from '../InAppBrowserNotice/InAppBrowserNotice';
import { GoogleUnavailableNotice } from '../GoogleUnavailableNotice/GoogleUnavailableNotice';
import { WithMicrosoftLink } from '../forms/WithMicrosoftLink';
import sharedStyles from '../../styles/shared.module.css';
import styles from './PlanUnlockNotice.module.css';

type LinkState = 'idle' | 'sending' | 'sent' | 'suppressed' | 'error';

const PROVIDERS: ReadonlyArray<Exclude<PlanUnlockMethod, 'email'>> = [
  'google',
  'apple',
  'microsoft',
];

function surfaceOf(pathname: string): string {
  return pathname.split('/').find(Boolean) ?? 'home';
}

export function PlanUnlockNotice() {
  const { t } = useTranslation('planUnlock');
  const { t: tRenewal } = useTranslation('semesterRenewal');
  const { pathname, search } = useLocation();
  const { data } = useQuery({
    queryKey: ['planUnlock'],
    queryFn: getPlanUnlock,
    staleTime: 60_000,
  });
  const [linkState, setLinkState] = useState<LinkState>('idle');
  const shownRef = useRef(false);
  const surface = surfaceOf(pathname);
  const returnTo = `${pathname}${search}`;

  useEffect(() => {
    if (data?.locked !== true || shownRef.current) return;
    shownRef.current = true;
    track('plan_unlock_shown', { surface, methods: data.methods });
  }, [data, surface]);

  if (data?.locked !== true) return null;

  const { email, methods } = data;
  const providers = PROVIDERS.filter((method) => methods.includes(method));
  const offersLink = methods.includes('email');

  const choose = (method: PlanUnlockMethod) =>
    track('plan_unlock_method_chosen', { method, surface });

  const linkPending = linkState === 'sending' || linkState === 'sent';

  const sendLink = async () => {
    if (linkPending) return;
    choose('email');
    setLinkState('sending');
    try {
      const response = await get2ankiApi().requestMagicLink(
        email,
        'login',
        returnTo
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        setLinkState('error');
      } else if (body?.suppressed === true) {
        setLinkState('suppressed');
      } else {
        setLinkState('sent');
      }
    } catch {
      setLinkState('error');
    }
  };

  const linkMessage = (): string | null => {
    switch (linkState) {
      case 'sent':
        return t('sent', { email });
      case 'suppressed':
        return providers.length > 0
          ? t('suppressed', { email })
          : t('suppressedSupportOnly', { email });
      case 'error':
        return t('error');
      default:
        return null;
    }
  };
  const message = linkMessage();

  return (
    <section className={styles.notice} aria-labelledby="plan-unlock-title">
      <p id="plan-unlock-title" className={styles.title}>
        {t('title')}
      </p>
      <p className={styles.body} data-hj-suppress>
        {t('body', { email })}
      </p>
      {offersLink && (
        <button
          type="button"
          className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline} ${styles.sendLink}`}
          onClick={sendLink}
          aria-disabled={linkPending}
        >
          {linkState === 'sending' ? t('sending') : t('sendLink')}
        </button>
      )}
      <p className={styles.status} role="status" data-hj-suppress>
        {message ?? ''}
      </p>
      {providers.length > 0 && (
        <>
          <p className={styles.help} data-hj-suppress>
            {t('orProvider', { email })}
          </p>
          {providers.includes('google') && (
            <>
              <InAppBrowserNotice surface="plan_unlock" />
              <GoogleUnavailableNotice
                kind="signIn"
                emailLinkLabel={t('sendLink')}
              />
            </>
          )}
          <div className={styles.providers}>
            {providers.includes('google') && (
              <WithGoogleLink
                text={getVisibleText('navigation.login.google')}
                redirect={returnTo}
                onSelect={() => choose('google')}
              />
            )}
            {providers.includes('apple') && (
              <WithAppleLink
                text="Sign in with Apple"
                redirect={returnTo}
                onSelect={() => choose('apple')}
              />
            )}
            {providers.includes('microsoft') && (
              <WithMicrosoftLink
                text={getVisibleText('navigation.login.microsoft')}
                redirect={returnTo}
                onSelect={() => choose('microsoft')}
              />
            )}
          </div>
        </>
      )}
      {methods.length === 0 && <p className={styles.help}>{t('noMethods')}</p>}
      <p className={styles.help}>{tRenewal('confirmEmailEffects')}</p>
    </section>
  );
}
