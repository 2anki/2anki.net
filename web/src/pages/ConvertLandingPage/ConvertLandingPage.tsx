import type { ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { PhotoToDeckStart } from '../../components/PhotoToDeckStart/PhotoToDeckStart';
import type { ErrorHandlerType } from '../../components/errors/helpers/getErrorMessage';
import LandingPage from '../LandingPage/LandingPage';
import NotFoundPage from '../NotFoundPage';
import ApkgCsvExportForm from './ApkgCsvExportForm';
import { CONVERT_LANDING_PAGES } from './convertLandingConfig';

const IMAGE_PAGES = new Set([
  '/convert/photo-to-anki',
  '/convert/screenshot-to-anki',
]);

function heroSlotFor(pathname: string): ReactNode {
  if (pathname === '/convert/apkg-to-csv') {
    return <ApkgCsvExportForm />;
  }
  if (IMAGE_PAGES.has(pathname)) {
    return <PhotoToDeckStart source={pathname} />;
  }
  return undefined;
}

interface Props {
  setErrorMessage: ErrorHandlerType;
}

function ConvertLandingPage({ setErrorMessage }: Readonly<Props>) {
  const { slug } = useParams<{ slug: string }>();
  const copy = slug == null ? undefined : CONVERT_LANDING_PAGES.get(slug);

  if (copy != null) {
    return (
      <LandingPage
        copy={copy}
        setErrorMessage={setErrorMessage}
        heroSlot={heroSlotFor(copy.pathname)}
      />
    );
  }

  return <NotFoundPage />;
}

export default ConvertLandingPage;
