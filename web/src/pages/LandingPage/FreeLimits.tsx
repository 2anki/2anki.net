import { useTranslation } from 'react-i18next';
import { ANONYMOUS_CARD_CAP, FREE_MONTHLY_CARDS } from '../LimitPage/LimitWall';
import styles from './LandingPage.module.css';

const LIMITS_HEADING_ID = 'landing-free-limits-heading';

interface FreeLimitsLineProps {
  readonly registerHref: string;
  readonly dayPassPrice: string;
}

export function FreeLimitsLine({
  registerHref,
  dayPassPrice,
}: FreeLimitsLineProps) {
  const { t } = useTranslation('landing');
  return (
    <p className={styles.limitsLine}>
      {t('hero.orPrefix', { defaultValue: 'or ' })}
      <a href={registerHref}>
        {t('hero.signUpFree', { defaultValue: 'sign up free' })}
      </a>
      {t('hero.upsellSeparator', { defaultValue: '. ' })}
      <a href="/pricing/">
        {t('hero.getDayPass', {
          price: dayPassPrice,
          defaultValue: 'Get a Day Pass for {{price}}.',
        })}
      </a>
    </p>
  );
}

export function FreeLimitsSection() {
  const { t } = useTranslation('landing');
  return (
    <section className={styles.section} aria-labelledby={LIMITS_HEADING_ID}>
      <div className={`${styles.container} ${styles.limitsGrid}`}>
        <div className={styles.limitsText}>
          <h2 id={LIMITS_HEADING_ID} className={styles.sectionHeading}>
            {t('limits.heading')}
          </h2>
          <p className={styles.limitsIntro}>{t('limits.intro')}</p>
        </div>
        <div className={styles.tableWrap}>
          <table
            className={styles.limitsTable}
            aria-labelledby={LIMITS_HEADING_ID}
          >
            <thead>
              <tr>
                <td />
                <th scope="col">{t('limits.colNoAccount')}</th>
                <th scope="col">{t('limits.colFreeAccount')}</th>
                <th scope="col">{t('limits.colPaid')}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">{t('limits.rowCards')}</th>
                <td>
                  {t('limits.cardsNoAccount', { cap: ANONYMOUS_CARD_CAP })}
                </td>
                <td>
                  {t('limits.cardsFreeAccount', {
                    monthly: FREE_MONTHLY_CARDS,
                  })}
                </td>
                <td>{t('limits.cardsPaid')}</td>
              </tr>
              <tr>
                <th scope="row">{t('limits.rowFileSize')}</th>
                <td>{t('limits.sizeFree')}</td>
                <td>{t('limits.sizeFree')}</td>
                <td>{t('limits.sizePaid')}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
