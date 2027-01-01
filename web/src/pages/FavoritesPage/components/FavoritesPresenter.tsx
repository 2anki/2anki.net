import { Dispatch, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../../components/EmptyState/EmptyState';
import { ErrorHandlerType } from '../../../components/errors/helpers/getErrorMessage';
import NotionObject from '../../../lib/interfaces/NotionObject';
import Favorites from './Favorites';

interface Props {
  favorites: NotionObject[];
  setError: ErrorHandlerType;
  setFavorites: Dispatch<SetStateAction<NotionObject[]>>;
  freePlan?: boolean;
}

export default function FavoritesPresenter({
  setError,
  setFavorites,
  favorites,
  freePlan,
}: Readonly<Props>) {
  const { t } = useTranslation('search');
  if (favorites.length === 0) {
    return (
      <EmptyState
        title={t('favorites.empty')}
        description={t('favorites.hint')}
        actionLabel={t('searchBar.label')}
        actionHref="/notion"
      />
    );
  }
  return (
    <Favorites
      setError={setError}
      setFavorites={setFavorites}
      favorites={favorites}
      freePlan={freePlan}
    />
  );
}
