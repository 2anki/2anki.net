import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import sharedStyles from '../../../styles/shared.module.css';
import styles from './FirstDeckGuide.module.css';

export const NOTION_EXPORT_HELP_HREF =
  '/documentation/start-here/upload-a-file/';

const STEPS = [
  { number: '1', title: 'step1Title', body: 'step1Body' },
  { number: '2', title: 'step2Title', body: 'step2Body' },
  { number: '3', title: 'step3Title', body: 'step3Body' },
] as const;

export function FirstDeckGuide() {
  const { t } = useTranslation('firstDeckGuide');
  const headingId = useId();
  return (
    <section
      className={`${sharedStyles.card} ${styles.guide}`}
      aria-labelledby={headingId}
    >
      <h2 id={headingId} className={sharedStyles.sectionTitle}>
        {t('title')}
      </h2>
      <p className={styles.intro}>{t('intro')}</p>
      <ol className={styles.steps} role="list">
        {STEPS.map((step) => (
          <li key={step.number} className={styles.step} role="listitem">
            <span className={styles.stepNumber} aria-hidden="true">
              {step.number}
            </span>
            <p className={styles.stepTitle}>{t(step.title)}</p>
            <p className={styles.stepBody}>{t(step.body)}</p>
            {step.number === '1' && (
              <div className={styles.actions}>
                <Link
                  to="/upload/"
                  className={`${sharedStyles.btnPrimary} ${sharedStyles.btnInline}`}
                >
                  {t('uploadFile')}
                </Link>
                <Link to="/notion" className={sharedStyles.btnSecondary}>
                  {t('pickNotionPage')}
                </Link>
              </div>
            )}
          </li>
        ))}
      </ol>
      <p className={styles.help}>
        <a href={NOTION_EXPORT_HELP_HREF}>{t('exportHelp')}</a>
      </p>
    </section>
  );
}
