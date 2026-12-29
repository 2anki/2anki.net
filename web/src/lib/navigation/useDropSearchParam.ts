import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

export function useDropSearchParam(name: string): void {
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (!params.has(name)) return;
    params.delete(name);
    const query = params.toString();
    navigate(
      {
        pathname: location.pathname,
        search: query === '' ? '' : `?${query}`,
        hash: location.hash,
      },
      { replace: true, state: location.state }
    );
  }, [
    name,
    location.pathname,
    location.search,
    location.hash,
    location.state,
    navigate,
  ]);
}
