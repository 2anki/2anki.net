import { useTranslation } from 'react-i18next';
import styles from './HomeExample.module.css';

const TOGGLE_COUNT = 3;

function ChevronDown() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={styles.icon}
    >
      <path d="M19.5 8.25 12 15.75 4.5 8.25" />
    </svg>
  );
}

function ChevronRight() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={styles.icon}
    >
      <path d="m8.25 4.5 7.5 7.5-7.5 7.5" />
    </svg>
  );
}

function ArrowDown() {
  return (
    <svg
      aria-hidden="true"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={styles.arrow}
    >
      <path d="M12 4.5v15" />
      <path d="m18.75 12.75-6.75 6.75-6.75-6.75" />
    </svg>
  );
}

export function HomeExample() {
  const { t } = useTranslation('homepage');
  return (
    <figure className={styles.example} aria-label={t('example.label')}>
      <p className={styles.stepLabel}>
        <span className={styles.stepNumber}>1</span>
        {t('example.notesStep')}
      </p>
      <div className={styles.notes}>
        <p className={styles.pageTitle}>{t('example.pageTitle')}</p>
        <div className={styles.openToggle}>
          <p className={styles.toggleTitleOpen}>
            <ChevronDown />
            <span>{t('example.firstQuestion')}</span>
          </p>
          <p className={styles.toggleBody}>{t('example.firstAnswer')}</p>
        </div>
        <p className={styles.toggleTitle}>
          <ChevronRight />
          <span>{t('example.secondQuestion')}</span>
        </p>
        <p className={styles.toggleTitle}>
          <ChevronRight />
          <span>{t('example.thirdQuestion')}</span>
        </p>
      </div>

      <div className={styles.read}>
        <ArrowDown />
        <p className={styles.readText}>
          <span className={styles.stepNumber}>2</span>
          <span>{t('example.readStep')}</span>
        </p>
      </div>

      <p className={styles.stepLabel}>
        <span className={styles.stepNumber}>3</span>
        {t('example.cardStep')}
      </p>
      <div className={styles.card}>
        <div className={styles.cardMeta}>
          <span>{t('example.deckName')}</span>
          <span>Basic</span>
        </div>
        <p className={styles.cardFront}>{t('example.firstQuestion')}</p>
        <div className={styles.cardBack}>
          <p className={styles.cardAnswer}>{t('example.answer')}</p>
          <p className={styles.cardDetail}>{t('example.answerDetail')}</p>
        </div>
      </div>
      <p className={styles.fileLine}>
        {t('example.fileLine', {
          name: t('example.fileName'),
          count: TOGGLE_COUNT,
        })}
      </p>
    </figure>
  );
}
