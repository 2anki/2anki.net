import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

export function AiProviderRefusal() {
  const { t } = useTranslation(['chat', 'common']);
  return (
    <>
      {t('chat:errors.aiProviderUnavailable')}{' '}
      <Link to="/account">{t('common:nav.account')}</Link>
    </>
  );
}
