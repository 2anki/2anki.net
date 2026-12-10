import {
  useEffect,
  useId,
  useRef,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Helmet } from 'react-helmet-async';
import {
  PASS_BENEFIT_KEYS,
  PassCards,
} from '../PricingPage/components/PassCards';
import type { PassPriceDisplay } from '../../lib/hooks/usePassPrices';
import styles from './LimitPage.module.css';

export const FREE_MONTHLY_CARDS = 100;
export const ANONYMOUS_CARD_CAP = 21;

export type PassKind = '24h' | '7d' | '120d';

const SHARED_PASS_BENEFIT_KEYS = PASS_BENEFIT_KEYS.filter(
  (key) => key !== 'pricing.pass.noSubscription'
);

interface LimitWallProps {
  pendingPass: PassKind | null;
  onPass: (kind: PassKind) => void;
  passError: string | null;
  unlimitedHref: string;
  unlimitedPrice?: string;
  onUnlimitedClick: (event: MouseEvent<HTMLAnchorElement>) => void;
  notice?: ReactNode;
  featureSemester?: boolean;
  passPrices?: PassPriceDisplay;
  usageLine?: string | null;
  usage?: CardUsage | null;
  heading?: string | null;
  subheading?: string | null;
}

interface CardUsage {
  used: number;
  limit: number;
}

function UsageMeter({ used, limit }: Readonly<CardUsage>) {
  const filled = Math.min(100, Math.round((used / limit) * 100));
  return (
    <div className={styles.meter} aria-hidden="true">
      <span className={styles.meterFigures}>
        {used} / {limit}
      </span>
      <span className={styles.meterTrack}>
        <span className={styles.meterFill} style={{ width: `${filled}%` }} />
      </span>
    </div>
  );
}

export function LimitWall({
  pendingPass,
  onPass,
  passError,
  unlimitedHref,
  unlimitedPrice,
  onUnlimitedClick,
  notice,
  featureSemester = false,
  passPrices,
  usageLine = null,
  usage = null,
  heading = null,
  subheading = null,
}: Readonly<LimitWallProps>) {
  const { t } = useTranslation('accountx');
  const offerHeadingId = useId();
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (passError != null) {
      errorRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [passError]);

  return (
    <div className={styles.wall}>
      <Helmet>
        <title>{t('limit.pageTitle')}</title>
      </Helmet>

      <div className={styles.wallStatus}>
        {usage != null && <UsageMeter used={usage.used} limit={usage.limit} />}
        <header className={styles.wallHeader}>
          <h1 className={styles.wallHeading}>
            {heading ?? t('limit.headline')}
          </h1>
          <p className={styles.wallSubheading}>
            {usageLine == null ? '' : `${usageLine} `}
            {subheading ?? t('limit.subheading', { limit: FREE_MONTHLY_CARDS })}
          </p>
        </header>

        {notice}
      </div>

      <section className={styles.wallOffer} aria-labelledby={offerHeadingId}>
        <h2 id={offerHeadingId} className={styles.wallOfferHeading}>
          {t('limit.payOnce')}
        </h2>
        <ul
          className={styles.sharedBenefits}
          aria-label={t('limit.passIncludes')}
        >
          {SHARED_PASS_BENEFIT_KEYS.map((key) => (
            <li key={key} className={styles.sharedBenefit}>
              {t(`common:${key}`)}
            </li>
          ))}
        </ul>
        {passError && (
          <p ref={errorRef} className={styles.planError} role="alert">
            {passError}
          </p>
        )}
        <div className={styles.wallPasses}>
          <PassCards
            onDayPass={() => onPass('24h')}
            onWeekPass={() => onPass('7d')}
            onSemesterPass={() => onPass('120d')}
            dayPassPending={pendingPass === '24h'}
            weekPassPending={pendingPass === '7d'}
            semesterPassPending={pendingPass === '120d'}
            featureDayPass={!featureSemester}
            featureSemester={featureSemester}
            benefits={[]}
            prices={passPrices}
          />
        </div>

        <p className={styles.proLine}>
          <span>
            {unlimitedPrice == null
              ? t('limit.proLineNoPrice')
              : t('limit.proLine', { price: unlimitedPrice })}
          </span>{' '}
          <a href={unlimitedHref} onClick={onUnlimitedClick}>
            {t('limit.upgradeToUnlimited')}
          </a>
        </p>
      </section>

      <p className={styles.wallBack}>
        <Link to="/upload">{t('limit.backToUpload')}</Link>
      </p>
    </div>
  );
}
