import type { ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { track } from '../../lib/analytics/track';
import { ANONYMOUS_CARD_CAP, FREE_MONTHLY_CARDS } from '../LimitPage/LimitWall';
import styles from './HomePage.module.css';

function ChevronDown() {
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
      className={styles.faqChevron}
    >
      <path d="M19.5 8.25 12 15.75 4.5 8.25" />
    </svg>
  );
}

export function Question({
  question,
  children,
  open = false,
}: Readonly<{ question: string; children: ReactNode; open?: boolean }>) {
  return (
    <details className={styles.faqItem} open={open}>
      <summary className={styles.faqQuestion}>
        <span>{question}</span>
        <ChevronDown />
      </summary>
      <p className={styles.faqAnswer}>{children}</p>
    </details>
  );
}

export function HomeFaq({ providerName }: Readonly<{ providerName: string }>) {
  const { t } = useTranslation('homepage');
  const { t: tTable } = useTranslation('pricingtable');
  const { t: tAi } = useTranslation('aiPreview');

  return (
    <section
      className={`${styles.section} ${styles.sectionAlt}`}
      aria-labelledby="home-faq-title"
    >
      <div className={`${styles.container} ${styles.split}`}>
        <h2
          id="home-faq-title"
          className={`${styles.sectionTitle} ${styles.splitLead}`}
        >
          {t('faq.heading')}
        </h2>
        <div className={styles.faqList}>
          <Question question={t('faq.accountQuestion')} open>
            {t('faq.accountAnonymous', { count: ANONYMOUS_CARD_CAP })}{' '}
            {t('faq.accountFree', { count: FREE_MONTHLY_CARDS })}
          </Question>
          <Question question={t('faq.notesQuestion')}>
            {t('faq.notesAnswer')}
          </Question>
          <Question question={t('faq.claudeQuestion')}>
            {t('faq.claudeAnswer', {
              choice: tAi('choiceLabel'),
              provider: providerName,
            })}
          </Question>
          <Question question={t('faq.typesQuestion')}>
            <Trans
              t={t}
              i18nKey="faq.typesAnswer"
              components={{
                page: (
                  <Link
                    to="/card-options"
                    onClick={() => track('home_card_options_link_clicked')}
                  />
                ),
              }}
            />
          </Question>
          <Question question={tTable('faq.q7.question')}>
            {tTable('faq.q7.answer')}
          </Question>
          <Question question={tTable('faq.q5.question')}>
            {t('faq.cancelAnswer')}
          </Question>
        </div>
      </div>
    </section>
  );
}
