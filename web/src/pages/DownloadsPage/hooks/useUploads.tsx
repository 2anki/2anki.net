import { useState, useEffect } from 'react';

import Backend from '../../../lib/backend';
import { UNAUTHORIZED } from '../../../lib/backend/http';
import UserUpload from '../../../lib/interfaces/UserUpload';
import { keepIfUnchanged, pollWhileVisible } from '../../../lib/polling';
import { reportClientError } from '../../../lib/reportClientError';

interface UseUploads {
  error: unknown;
  loading: boolean;
  uploads: UserUpload[] | undefined;
  failedDeleteKey: string | null;
  deleteUpload: (key: string) => Promise<void>;
  refreshUploads: () => Promise<void>;
}

const isUnauthorized = (error: unknown): boolean =>
  (error as { status?: unknown } | undefined)?.status === UNAUTHORIZED;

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
    try {
      await backend.deleteUpload(key);
      setUploads(uploads?.filter((u) => u.key !== key));
    } catch (err) {
      if (isUnauthorized(err)) {
        setError(err);
      } else {
        reportClientError(err);
        setFailedDeleteKey(key);
      }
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
