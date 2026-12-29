import FavoritesContainer from './components/FavoritesContainer';
import { ErrorHandlerType } from '../../components/errors/helpers/getErrorMessage';
import { isPayingUser } from '../../components/NavigationBar/helpers/getPlanLabel';
import { get2ankiApi } from '../../lib/backend/get2ankiApi';
import { useUserLocals } from '../../lib/hooks/useUserLocals';

interface FavoritesPageProps {
  setError: ErrorHandlerType;
}

export function FavoritesPage({ setError }: Readonly<FavoritesPageProps>) {
  const { data: userLocals } = useUserLocals();
  const freePlan =
    userLocals?.user?.id != null &&
    !isPayingUser(userLocals?.locals) &&
    userLocals?.autoSyncActive !== true;
  return (
    <FavoritesContainer
      backend={get2ankiApi()}
      setError={setError}
      freePlan={freePlan}
    />
  );
}
