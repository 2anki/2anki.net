import type { ReactNode } from 'react';

import { useUserLocals } from '../../lib/hooks/useUserLocals';
import { hasSessionHint } from '../../lib/sessionHint';

interface Props {
  signedIn: ReactNode;
  signedOut: ReactNode;
  pending: ReactNode;
  signedOutReserveClassName?: string;
}

export function SessionCta({
  signedIn,
  signedOut,
  pending,
  signedOutReserveClassName,
}: Readonly<Props>) {
  const { data } = useUserLocals();

  if (data != null) {
    return <>{data.user?.id == null ? signedOut : signedIn}</>;
  }

  const reservesSignedOutSpace =
    signedOutReserveClassName != null && !hasSessionHint();
  return (
    <>
      {pending}
      {reservesSignedOutSpace && (
        <div className={signedOutReserveClassName} aria-hidden="true" />
      )}
    </>
  );
}
