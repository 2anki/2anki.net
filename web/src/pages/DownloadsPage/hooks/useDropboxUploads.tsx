import { useState, useEffect } from 'react';

import { redirectOnError } from '../../../components/shared/redirectOnError';
import Backend, { DropboxUpload } from '../../../lib/backend';
import { attemptDelete } from './attemptDelete';

interface UseDropboxUploads {
  uploads: DropboxUpload[];
  loading: boolean;
  error: boolean;
  failedDeleteId: number | null;
  deleteUpload: (id: number) => Promise<void>;
  loadMore: () => Promise<void>;
  hasMore: boolean;
}

const PAGE_SIZE = 10;
const LOAD_MORE_SIZE = 20;

export default function useDropboxUploads(backend: Backend): UseDropboxUploads {
  const [uploads, setUploads] = useState<DropboxUpload[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [failedDeleteId, setFailedDeleteId] = useState<number | null>(null);

  useEffect(() => {
    backend
      .getDropboxUploads(0)
      .then((data) => {
        setUploads(data);
        setHasMore(data.length >= PAGE_SIZE);
      })
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, [backend]);

  const deleteUpload = async (id: number) => {
    if (isDeleting) return;
    setIsDeleting(true);
    setFailedDeleteId(null);
    const outcome = await attemptDelete(() => backend.deleteDropboxUpload(id));
    if (outcome.kind === 'deleted') {
      setUploads((prev) => prev.filter((u) => u.id !== id));
    } else if (outcome.kind === 'signedOut') {
      redirectOnError(outcome.error);
    } else {
      setFailedDeleteId(id);
    }
    setIsDeleting(false);
  };

  const loadMore = async () => {
    const nextOffset = offset + LOAD_MORE_SIZE;
    try {
      const data = await backend.getDropboxUploads(nextOffset);
      setUploads((prev) => [...prev, ...data]);
      setOffset(nextOffset);
      setHasMore(data.length >= PAGE_SIZE);
    } catch {
      setError(true);
    }
  };

  return {
    uploads,
    loading,
    error,
    failedDeleteId,
    deleteUpload,
    loadMore,
    hasMore,
  };
}
