import { useTranslation } from 'react-i18next';
import { IosAppLink } from '../../components/IosAppLink/IosAppLink';
import styles from './HomeExample.module.css';

const CARDS = [
  { question: 'firstQuestion', answer: 'answer' },
  { question: 'secondQuestion', answer: 'secondAnswer' },
  { question: 'thirdQuestion', answer: 'thirdAnswer' },
] as const;

export function HomeExample() {
  const { t } = useTranslation('homepage');

  return (
    <section className={styles.example} aria-labelledby="home-steps-title">
      <h2 id="home-steps-title" className={styles.heading}>
        {t('steps.heading')}
      </h2>
      <figure className={styles.figure} aria-label={t('example.label')}>
        <div className={styles.source}>
          <p className={styles.pageTitle}>{t('example.pageTitle')}</p>
          <ul className={styles.toggles} aria-hidden="true">
            {CARDS.map((card, index) => (
              <li key={card.question}>
                {t(`example.${card.question}`)}
                {index === 0 && (
                  <div className={styles.toggleContent}>
                    <span className={styles.answer}>{t('example.answer')}</span>
                    <span className={styles.detail}>
                      {t('example.answerDetail')}
                    </span>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
        <p id="home-example-mapping" className={styles.explanation}>
          {t('example.readStep')}
        </p>
        <table className={styles.table} aria-describedby="home-example-mapping">
          <caption className={styles.caption}>{t('example.cardStep')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('example.front')}</th>
              <th scope="col">{t('example.back')}</th>
            </tr>
          </thead>
          <tbody>
            {CARDS.map((card, index) => (
              <tr key={card.question}>
                <th scope="row">{t(`example.${card.question}`)}</th>
                <td>
                  <span className={styles.answer}>
                    {t(`example.${card.answer}`)}
                  </span>
                  {index === 0 && (
                    <span className={styles.detail}>
                      {t('example.answerDetail')}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <figcaption className={styles.readout}>
          <span>{t('example.deckName')}</span>
          <span>Basic</span>
          <span className={styles.fileLine}>
            {t('example.fileLine', {
              name: t('example.fileName'),
              count: CARDS.length,
            })}
          </span>
        </figcaption>
      </figure>
      <ol className={styles.steps} role="list">
        <li>
          <span className={styles.index} aria-hidden="true">
            1
          </span>
          <h3 className={styles.stepTitle}>{t('steps.drop.title')}</h3>
        </li>
        <li>
          <span className={styles.index} aria-hidden="true">
            2
          </span>
          <h3 className={styles.stepTitle}>{t('steps.build.title')}</h3>
        </li>
        <li>
          <span className={styles.index} aria-hidden="true">
            3
          </span>
          <div>
            <h3 className={styles.stepTitle}>{t('steps.open.title')}</h3>
            <IosAppLink placement="home_study_step" copy="study" />
          </div>
        </li>
      </ol>
    </section>
  );
}
