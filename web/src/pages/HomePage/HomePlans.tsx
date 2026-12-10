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

function useLiveProPrice(): string | null {
  const { t } = useTranslation('homepage');
  const { data } = useQuery({
    queryKey: ['checkoutPrices'],
    queryFn: () => get2ankiApi().getCheckoutPrices(),
    staleTime: FIVE_MINUTES_MS,
    retry: false,
  });
  if (data == null) return null;
  const monthly = formatMonthly(data.monthly.cents);
  if (data.annual.cents > 0) {
    return t('plans.proMonthlyOrYearly', {
      monthly,
      annual: formatAnnual(data.annual.cents),
    });
  }
  return t('plans.proMonthly', { monthly });
}

function useLivePassPriceLine(): string | null {
  const { t } = useTranslation('homepage');
  const prices = useLivePassPrices();
  const day = prices['24h'];
  const week = prices['7d'];
  const semester = prices['120d'];
  if (day == null || week == null || semester == null) return null;
  return t('plans.passPrices', { day, week, semester });
}

function PlanHeading({
  name,
  price,
}: Readonly<{ name: string; price: string | null }>) {
  return (
    <th scope="col" className={styles.planHead}>
      <span className={styles.planName}>{name}</span>
      {price != null && <span className={styles.planPrice}>{price}</span>}
    </th>
  );
}

function Figure({ children }: Readonly<{ children: string | number }>) {
  return <span className={styles.figure}>{children}</span>;
}

export function HomePlans() {
  const { t } = useTranslation('homepage');
  const { t: tTable } = useTranslation('pricingtable');
  const proPrice = useLiveProPrice();
  const passPrice = useLivePassPriceLine();
  const free = formatMonthly(0);
  const unlimited = tTable('cells.unlimited');
  const notIncluded = tTable('notIncluded');

  return (
    <section
      className={`${pageStyles.section} ${pageStyles.sectionAlt}`}
      aria-labelledby="home-plans-title"
    >
      <div className={pageStyles.container}>
        <div className={styles.head}>
          <div className={styles.headText}>
            <h2 id="home-plans-title" className={pageStyles.sectionTitle}>
              {t('plans.heading')}
            </h2>
            <p className={pageStyles.sectionIntro}>{t('plans.intro')}</p>
          </div>
          <Link to="/pricing" className={pageStyles.secondaryLink}>
            {t('plans.seePlans')}
          </Link>
        </div>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <td className={styles.corner} />
                <PlanHeading name={t('plans.noAccount')} price={free} />
                <PlanHeading name={t('plans.freeAccount')} price={free} />
                <PlanHeading name={t('plans.passes')} price={passPrice} />
                <PlanHeading name="Pro" price={proPrice} />
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">{t('plans.cards')}</th>
                <td data-plan={t('plans.noAccount')}>
                  {t('plans.perConversion', { cards: ANONYMOUS_CARD_CAP })}
                </td>
                <td data-plan={t('plans.freeAccount')}>
                  {t('plans.perMonth', { cards: FREE_MONTHLY_CARDS })}
                </td>
                <td data-plan={t('plans.passes')}>
                  {t('plans.whilePassLasts')}
                </td>
                <td data-plan="Pro">{unlimited}</td>
              </tr>
              <tr>
                <th scope="row">{t('plans.uploadSize')}</th>
                <td data-plan={t('plans.noAccount')}>
                  <Figure>{FREE_UPLOAD_LABEL}</Figure>
                </td>
                <td data-plan={t('plans.freeAccount')}>
                  <Figure>{FREE_UPLOAD_LABEL}</Figure>
                </td>
                <td data-plan={t('plans.passes')}>
                  {t('plans.aboutSize', { size: PAID_UPLOAD_LABEL })}
                </td>
                <td data-plan="Pro">
                  {t('plans.aboutSize', { size: PAID_UPLOAD_LABEL })}
                </td>
              </tr>
              <tr>
                <th scope="row">{t('plans.aiCredits')}</th>
                <td data-plan={t('plans.noAccount')}>{notIncluded}</td>
                <td data-plan={t('plans.freeAccount')}>{notIncluded}</td>
                <td data-plan={t('plans.passes')}>{tTable('included')}</td>
                <td data-plan="Pro">{tTable('cells.creditsMonth')}</td>
              </tr>
              <tr>
                <th scope="row">{t('plans.howYouPay')}</th>
                <td data-plan={t('plans.noAccount')}>
                  {t('plans.payNothing')}
                </td>
                <td data-plan={t('plans.freeAccount')}>
                  {t('plans.payNothing')}
                </td>
                <td data-plan={t('plans.passes')}>{t('plans.payOnce')}</td>
                <td data-plan="Pro">{t('plans.paySubscription')}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className={styles.note}>{t('plans.currencyNote')}</p>
      </div>
    </section>
  );
}
