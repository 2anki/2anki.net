import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useAppLanguage } from '../../lib/i18n/useAppLanguage';
import { Link } from 'react-router-dom';
import {
  CONSENT_CHANGE_EVENT,
  needsBanner,
  setConsent,
} from '../../lib/consent/consent';
import styles from './CookieBanner.module.css';

function useReservePageBottom(
  bannerRef: RefObject<HTMLElement | null>,
  open: boolean
) {
  useLayoutEffect(() => {
    const banner = bannerRef.current;
    if (!open || banner == null) {
      return;
    }
    const body = document.body;
    const reserve = () => {
      const covered =
        globalThis.innerHeight - banner.getBoundingClientRect().top;
      body.style.paddingBottom = `${Math.max(0, Math.ceil(covered))}px`;
    };
    reserve();
    const observer = new ResizeObserver(reserve);
    observer.observe(banner);
    globalThis.addEventListener('resize', reserve);
    return () => {
      observer.disconnect();
      globalThis.removeEventListener('resize', reserve);
      body.style.removeProperty('padding-bottom');
    };
  }, [bannerRef, open]);
}

/**
 * Shown once to visitors the server placed in the EEA/UK/CH until they pick.
 * Both choices carry equal weight; "Only necessary" keeps the site working
 * and leaves analytics in cookieless mode, ads and Hotjar off.
 */
export function CookieBanner() {
  const { t } = useTranslation('consent');
  const appLanguage = useAppLanguage();
  const [open, setOpen] = useState<boolean>(() => needsBanner());
  const bannerRef = useRef<HTMLElement>(null);
  useReservePageBottom(bannerRef, open);

  useEffect(() => {
    const refresh = () => setOpen(needsBanner());
    globalThis.addEventListener(CONSENT_CHANGE_EVENT, refresh);
    return () => globalThis.removeEventListener(CONSENT_CHANGE_EVENT, refresh);
  }, []);

  if (!open) {
    return null;
  }

  return (
    <section
      ref={bannerRef}
      className={styles.banner}
      role="region"
      aria-label={t('title')}
      data-testid="cookie-banner"
      lang={appLanguage}
    >
      <div className={styles.text}>
        <p className={styles.title}>{t('title')}</p>
        <p className={styles.body}>
          {t('body')}{' '}
          <Link to="/documentation/reference/privacy" className={styles.link}>
            {t('privacyLink')}
          </Link>
        </p>
      </div>
      <div className={styles.actions}>
        <button
          type="button"
          className={styles.secondary}
          onClick={() => setConsent('denied')}
        >
          {t('onlyNecessary')}
        </button>
        <button
          type="button"
          className={styles.primary}
          onClick={() => setConsent('granted')}
        >
          {t('acceptAll')}
        </button>
      </div>
    </section>
  );
}
