import { useTranslation } from 'react-i18next';
import styles from './ExampleCard.module.css';

export interface ExampleCardContent {
  deck: string;
  noteType: string;
  front: string;
  back: string;
  extra: string;
}

interface ExampleCardProps {
  content?: ExampleCardContent;
}

export function ExampleCard({ content }: Readonly<ExampleCardProps>) {
  const { t } = useTranslation('exampleCard');
  const card = content ?? {
    deck: t('deck'),
    noteType: t('noteType'),
    front: t('front'),
    back: t('back'),
    extra: t('extra'),
  };
  return (
    <figure className={styles.exampleCard} aria-label={t('label')}>
      <div className={styles.exampleMeta}>
        <span className={styles.mono}>{card.deck}</span>
        <span>{card.noteType}</span>
      </div>
      <p className={styles.exampleFront}>{card.front}</p>
      <div className={styles.hairline} aria-hidden="true" />
      <div className={styles.exampleBack}>
        <p className={styles.exampleAnswer}>{card.back}</p>
        <p className={styles.exampleExtra}>{card.extra}</p>
      </div>
    </figure>
  );
}
