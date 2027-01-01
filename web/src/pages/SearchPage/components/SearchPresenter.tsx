import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { ErrorHandlerType } from '../../../components/errors/helpers/getErrorMessage';
import { SkeletonList } from '../../../components/Skeleton/Skeleton';
import { get2ankiApi } from '../../../lib/backend/get2ankiApi';
import NotionObject from '../../../lib/interfaces/NotionObject';
import useFavorites from '../helpers/useFavorites';
import searchStyles from '../SearchPage.module.css';
import ListSearchResults from './ListSearchResults';
import SearchBar from './SearchBar';

interface SearchPresenterProps {
  inProgress: boolean;
  myPages: NotionObject[];
  setSearchQuery: (value: string) => void;
  searchQuery: string;
  triggerSearch: (force: boolean) => void;
  setError: ErrorHandlerType;
  onFavoriteChange?: (id: string, favorite: boolean) => void;
  workSpace: string | null;
  isLoggedIn: boolean;
  freePlan: boolean;
}

export default function SearchPresenter(props: Readonly<SearchPresenterProps>) {
  const navigate = useNavigate();
  const location = useLocation();
  const { t } = useTranslation('tools');
  const {
    inProgress,
    myPages,
    setSearchQuery,
    searchQuery,
    triggerSearch,
    setError,
    workSpace,
    isLoggedIn,
    freePlan,
  } = props;
  const [, setFavorites] = useFavorites(get2ankiApi(), isLoggedIn);
  const showsTopLevelPages = searchQuery.trim() === '' && myPages.length > 0;

  return (
    <>
      <div className={searchStyles.stickyBar}>
        <SearchBar
          value={searchQuery}
          inProgress={inProgress}
          onSearchQueryChanged={(s) => {
            if (location.search !== '') {
              navigate({ pathname: '/notion', search: '' }, { replace: true });
            }
            setSearchQuery(s);
          }}
          onSearchClicked={() => triggerSearch(false)}
        />
      </div>
      {inProgress && myPages.length === 0 && <SkeletonList count={3} />}
      {showsTopLevelPages && (
        <p className={searchStyles.pickerHelp}>{t('import.pagePickerHelp')}</p>
      )}
      <ListSearchResults
        setError={setError}
        setFavorites={setFavorites}
        onFavoriteChange={props.onFavoriteChange}
        results={myPages}
        handleEmpty={!inProgress}
        searchQuery={searchQuery}
        workSpace={workSpace}
        freePlan={freePlan}
      />
    </>
  );
}
