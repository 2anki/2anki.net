import { Trans, useTranslation } from 'react-i18next';
import {
  ANONYMOUS_CARD_CAP,
  FREE_MONTHLY_CARDS,
} from '../../pages/LimitPage/LimitWall';
import { ExampleCard } from '../ExampleCard/ExampleCard';
import styles from './AuthAside.module.css';

const BENEFIT_KEYS = ['notion', 'review'] as const;

export function SignUpBenefits() {
  const { t } = useTranslation('authPage');
  return (
    <aside className={styles.panel} aria-labelledby="signup-benefits-title">
      <div>
        <h2 id="signup-benefits-title" className={styles.panelHeading}>
          {t('benefits.heading')}
        </h2>
        <ul className={styles.benefits}>
          <li className={styles.benefit}>
            <p className={styles.benefitTitle}>
              <Trans
                t={t}
                i18nKey="benefits.cardsTitle"
                values={{
                  monthly: FREE_MONTHLY_CARDS,
                  cap: ANONYMOUS_CARD_CAP,
                }}
                components={{ num: <span className={styles.mono} /> }}
              />
            </p>
            <p className={styles.benefitBody}>
              {t('benefits.cardsBody', { cap: ANONYMOUS_CARD_CAP })}
            </p>
          </li>
          {BENEFIT_KEYS.map((key) => (
            <li key={key} className={styles.benefit}>
              <p className={styles.benefitTitle}>{t(`benefits.${key}Title`)}</p>
              <p className={styles.benefitBody}>{t(`benefits.${key}Body`)}</p>
            </li>
          ))}
        </ul>
      </div>
      <ExampleCard />
    </aside>
  );
}
