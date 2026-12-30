import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { track } from '../../lib/analytics/track';
import { trackNoticeOncePerLoad } from '../../lib/analytics/trackNoticeOncePerLoad';
import {
  InAppBrowserPlatform,
  inAppBrowserPlatform,
} from '../../lib/device/inAppBrowserPlatform';
import styles from './InAppBrowserNotice.module.css';

export type InAppBrowserNoticeSurface =
  | 'login'
  | 'register'
  | 'plan_unlock'
  | 'upload';

interface Props {
  readonly surface: InAppBrowserNoticeSurface;
}

type CopyStatus = 'idle' | 'copied' | 'failed';

const BROWSER_NAME: Record<InAppBrowserPlatform, string> = {
  ios: 'Safari',
  android: 'Chrome',
};

const BODY_KEY: Record<InAppBrowserNoticeSurface, 'body' | 'uploadBody'> = {
  login: 'body',
  register: 'body',
  plan_unlock: 'body',
  upload: 'uploadBody',
};

function PlatformNotice({
  surface,
  platform,
}: Props & { readonly platform: InAppBrowserPlatform }) {
  const { t } = useTranslation('inAppBrowser');
  const [status, setStatus] = useState<CopyStatus>('idle');
  const pageUrl = globalThis.location.href;
  const browser = BROWSER_NAME[platform];

  useEffect(() => {
    trackNoticeOncePerLoad('in_app_browser_notice_shown', surface, {
      surface,
      platform,
    });
  }, [surface, platform]);

  const copy = async () => {
    try {
      await globalThis.navigator.clipboard.writeText(pageUrl);
      setStatus('copied');
      track('in_app_browser_link_copied', { surface, platform });
    } catch {
      setStatus('failed');
    }
  };

  return (
    <div className={styles.notice}>
      <p className={styles.body}>{t(BODY_KEY[surface], { browser })}</p>
      <label htmlFor={`in-app-link-${surface}`} className={styles.srOnly}>
        {t('linkLabel')}
      </label>
      <div className={styles.row}>
        <input
          id={`in-app-link-${surface}`}
          type="text"
          readOnly
          value={pageUrl}
          className={styles.link}
          onFocus={(event) => event.currentTarget.select()}
        />
        <button
          type="button"
          className={styles.copy}
          onClick={() => void copy()}
        >
          {t('copy')}
        </button>
      </div>
      <p className={styles.status} role="status">
        {status === 'copied' && t('copied', { browser })}
        {status === 'failed' && t('copyFailed')}
      </p>
    </div>
  );
}

export function InAppBrowserNotice({ surface }: Props) {
  const platform = inAppBrowserPlatform();
  if (platform == null) return null;
  return <PlatformNotice surface={surface} platform={platform} />;
}
