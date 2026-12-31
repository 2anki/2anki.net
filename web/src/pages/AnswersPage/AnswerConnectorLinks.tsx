import { useTranslation } from 'react-i18next';

import { track } from '../../lib/analytics/track';
import sharedStyles from '../../styles/shared.module.css';
import { type AssistantConnector, CONNECTOR_LISTINGS } from './answersConfig';
import styles from './AnswersPage.module.css';

interface Props {
  path: string;
  connectors: ReadonlyArray<AssistantConnector>;
}

export function AnswerConnectorLinks({ path, connectors }: Readonly<Props>) {
  const { t } = useTranslation('landing');

  return (
    <div className={styles.connectors}>
      {connectors.map((assistant, index) => (
        <a
          key={assistant}
          href={CONNECTOR_LISTINGS.get(assistant)}
          className={
            index === 0
              ? `${sharedStyles.btnPrimary} ${styles.connectorButton}`
              : `${sharedStyles.btnSecondary} ${styles.connectorButton}`
          }
          onClick={() =>
            track('answers_connector_clicked', { path, assistant })
          }
        >
          {t(`answers.connector.${assistant}`)}
        </a>
      ))}
    </div>
  );
}
