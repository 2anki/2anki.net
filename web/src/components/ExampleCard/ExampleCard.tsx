import { useTranslation } from 'react-i18next';
import styles from './ExampleCard.module.css';

export function ExampleCard() {
  const { t } = useTranslation('exampleCard');
  return (
    <figure className={styles.exampleCard} aria-label={t('label')}>
      <div className={styles.exampleMeta}>
        <span className={styles.mono}>{t('deck')}</span>
        <span>{t('noteType')}</span>
      </div>
      <p className={styles.exampleFront}>{t('front')}</p>
      <div className={styles.hairline} aria-hidden="true" />
      <div className={styles.exampleBack}>
        <p className={styles.exampleAnswer}>{t('back')}</p>
        <p className={styles.exampleExtra}>{t('extra')}</p>
      </div>
    </figure>
  );
}
