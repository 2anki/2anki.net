import { useState, useEffect } from 'react';

import Backend from '../../../lib/backend';
import UserUpload from '../../../lib/interfaces/UserUpload';
import { keepIfUnchanged, pollWhileVisible } from '../../../lib/polling';
import { attemptDelete } from './attemptDelete';

interface UseUploads {
  error: unknown;
  loading: boolean;
  uploads: UserUpload[] | undefined;
  failedDeleteKey: string | null;
  deleteUpload: (key: string) => Promise<void>;
  refreshUploads: () => Promise<void>;
}

export default function useUploads(backend: Backend): UseUploads {
  const [uploads, setUploads] = useState<UserUpload[] | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [isDeleting, setIsDeleting] = useState(false);
  const [failedDeleteKey, setFailedDeleteKey] = useState<string | null>(null);

  const fetchUploads = async () => {
    try {
      return await backend.getUploads();
    } catch (fetchError) {
      setError(fetchError);
    }
    return undefined;
  };

  const refreshUploads = async () => {
    const data = await fetchUploads();
    if (data) {
      setUploads(data);
    }
  };
  const deleteUpload = async (key: string) => {
    if (isDeleting) {
      return;
    }

    setIsDeleting(true);
    setFailedDeleteKey(null);
    const outcome = await attemptDelete(() => backend.deleteUpload(key));
    if (outcome.kind === 'deleted') {
      setUploads(uploads?.filter((u) => u.key !== key));
    } else if (outcome.kind === 'signedOut') {
      setError(outcome.error);
    } else {
      setFailedDeleteKey(key);
    }
    setIsDeleting(false);
  };

  useEffect(() => {
    fetchUploads().then((data) => {
      setUploads(data);
      setLoading(false);
    });

    return pollWhileVisible(() => {
      fetchUploads().then((data) => {
        if (data) {
          setUploads((previous) => keepIfUnchanged(previous, data));
        }
      });
    }, 10000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backend]);

  return {
    deleteUpload,
    loading,
    uploads,
    failedDeleteKey,
    error,
    refreshUploads,
  };
}
