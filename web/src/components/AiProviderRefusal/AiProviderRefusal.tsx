import { Trans } from 'react-i18next';
import { Link } from 'react-router-dom';

export function AiProviderRefusal() {
  return (
    <Trans
      i18nKey="chat:errors.aiProviderUnavailableWithLink"
      components={{ account: <Link to="/account" /> }}
    />
  );
}
