import { useQuery } from '@tanstack/react-query';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { get2ankiApi } from '../../lib/backend/get2ankiApi';
import { useLivePassPrices } from '../../lib/hooks/usePassPrices';
import { ANONYMOUS_CARD_CAP, FREE_MONTHLY_CARDS } from '../LimitPage/LimitWall';
import { formatAnnual, formatMonthly } from '../PricingPage/pricing.constants';
import { FREE_UPLOAD_LABEL, PAID_UPLOAD_LABEL } from './homeFigures';
import styles from './HomePlans.module.css';
import pageStyles from './HomePage.module.css';

const FIVE_MINUTES_MS = 5 * 60 * 1000;

function useLiveProPrice(enabled: boolean): string | null {
  const { t } = useTranslation('homepage');
  const { data } = useQuery({
    queryKey: ['checkoutPrices'],
    queryFn: () => get2ankiApi().getCheckoutPrices(),
    staleTime: FIVE_MINUTES_MS,
    retry: false,
    enabled,
  });
  if (!enabled || data == null) return null;
  const monthly = formatMonthly(data.monthly.cents);
  if (data.annual.cents > 0) {
    return t('plans.proMonthlyOrYearly', {
      monthly,
      annual: formatAnnual(data.annual.cents),
    });
  }
  return t('plans.proMonthly', { monthly });
}

function useLivePassPriceLine(enabled: boolean): string | null {
  const { t } = useTranslation('homepage');
  const prices = useLivePassPrices();
  if (!enabled) return null;
  const day = prices['24h'];
  const week = prices['7d'];
  const semester = prices['120d'];
  if (day == null || week == null || semester == null) return null;
  return t('plans.passPrices', { day, week, semester });
}

function PlanLimits() {
  const { t } = useTranslation('homepage');
  const { t: tTable } = useTranslation('pricingtable');

  return (
    <details className={styles.limits}>
      <summary>{t('plans.limitSummary')}</summary>
      <p>
        {t('plans.freeLimits', {
          size: FREE_UPLOAD_LABEL,
          credits: tTable('notIncluded'),
        })}
      </p>
      <p>
        {t('plans.passLimits', {
          size: PAID_UPLOAD_LABEL,
          credits: tTable('included'),
        })}
      </p>
      <p>
        {t('plans.proLimits', {
          size: PAID_UPLOAD_LABEL,
          cards: tTable('cells.unlimited'),
          credits: tTable('cells.creditsMonth'),
        })}
      </p>
    </details>
  );
}

export function HomePlans({
  pricesEnabled,
}: Readonly<{ pricesEnabled: boolean }>) {
  const { t } = useTranslation('homepage');
  const proPrice = useLiveProPrice(pricesEnabled);
  const passPrice = useLivePassPriceLine(pricesEnabled);

  return (
    <section className={pageStyles.section} aria-labelledby="home-plans-title">
      <h2 id="home-plans-title" className={pageStyles.sectionTitle}>
        {t('plans.heading')}
      </h2>
      <p className={pageStyles.blockBody}>
        <Trans
          t={t}
          i18nKey="plans.allowance"
          values={{
            anonymous: ANONYMOUS_CARD_CAP,
            monthly: FREE_MONTHLY_CARDS,
          }}
          components={{ number: <strong className={styles.number} /> }}
        />
      </p>
      <p className={pageStyles.blockBody}>{t('plans.paid')}</p>
      <div className={styles.prices}>
        {passPrice != null && (
          <p>
            {t('plans.passes')}{' '}
            <span className={styles.price}>{passPrice}</span>
          </p>
        )}
        {proPrice != null && (
          <p>
            Pro <span className={styles.price}>{proPrice}</span>
          </p>
        )}
        {(proPrice != null || passPrice != null) && (
          <p className={styles.note}>{t('plans.currencyNote')}</p>
        )}
      </div>
      <div className={pageStyles.actions}>
        <Link to="/pricing/" className={pageStyles.textLink}>
          {t('plans.seePlans')}
        </Link>
      </div>
      <PlanLimits />
    </section>
  );
}
