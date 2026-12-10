import { Trans } from 'react-i18next';
import { Link } from 'react-router-dom';

export const THROWAWAY_EMAIL_CODE = 'disposable_email';

const PLANS_PATH = '/pricing?from=photo-disposable-email';

function noticeLinks() {
  return {
    email: <Link to="/account" />,
    plans: <Link to={PLANS_PATH} />,
  };
}

export function ThrowawayEmailPhotoRefusal() {
  return (
    <Trans
      i18nKey="accountx:limit.disposableEmailPhoto"
      components={noticeLinks()}
    />
  );
}

export function ThrowawayEmailPhotoHint() {
  return (
    <Trans
      i18nKey="accountx:limit.disposableEmailPhotoHint"
      components={noticeLinks()}
    />
  );
}
