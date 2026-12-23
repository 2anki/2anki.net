import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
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

function PlanDetails() {
  const { t } = useTranslation('homepage');
  const { t: tTable } = useTranslation('pricingtable');
  const names = [
    t('plans.noAccount'),
    t('plans.freeAccount'),
    t('plans.passes'),
    'Pro',
  ];
  const rows = [
    {
      label: t('plans.cards'),
      values: [
        t('plans.perConversion', { cards: ANONYMOUS_CARD_CAP }),
        t('plans.perMonth', { cards: FREE_MONTHLY_CARDS }),
        t('plans.whilePassLasts'),
        tTable('cells.unlimited'),
      ],
    },
    {
      label: t('plans.uploadSize'),
      values: [
        FREE_UPLOAD_LABEL,
        FREE_UPLOAD_LABEL,
        t('plans.aboutSize', { size: PAID_UPLOAD_LABEL }),
        t('plans.aboutSize', { size: PAID_UPLOAD_LABEL }),
      ],
    },
    {
      label: t('plans.aiCredits'),
      values: [
        tTable('notIncluded'),
        tTable('notIncluded'),
        tTable('included'),
        tTable('cells.creditsMonth'),
      ],
    },
  ];

  return (
    <details className={styles.details}>
      <summary>{t('plans.details')}</summary>
      <table className={styles.table} role="table">
        <thead role="rowgroup">
          <tr role="row">
            <td />
            {names.map((name) => (
              <th key={name} scope="col" role="columnheader">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row) => (
            <tr key={row.label} role="row">
              <th scope="row" role="rowheader">
                {row.label}
              </th>
              {row.values.map((value, index) => (
                <td key={names[index]} data-plan={names[index]} role="cell">
                  {value}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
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
      <div className={styles.figures}>
        <div>
          <span className={styles.figure}>{ANONYMOUS_CARD_CAP}</span>
          <span>{t('plans.conversionLabel')}</span>
          <strong>{t('plans.noAccount')}</strong>
        </div>
        <div>
          <span className={styles.figure}>{FREE_MONTHLY_CARDS}</span>
          <span>{t('plans.monthLabel')}</span>
          <strong>{t('plans.freeAccount')}</strong>
        </div>
      </div>
      <div className={styles.paid}>
        <h3>{t('plans.more')}</h3>
        <p>{t('plans.paid')}</p>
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
        <Link to="/pricing/" className={pageStyles.secondaryLink}>
          {t('plans.seePlans')}
        </Link>
      </div>
      <PlanDetails />
    </section>
  );
}
