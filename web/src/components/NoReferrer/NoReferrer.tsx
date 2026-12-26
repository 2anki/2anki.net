import { Helmet } from 'react-helmet-async';

export function NoReferrer() {
  return (
    <Helmet>
      <meta name="referrer" content="no-referrer" />
    </Helmet>
  );
}
