import { useState, useEffect } from 'react';

import { redirectOnError } from '../../../components/shared/redirectOnError';
import Backend, { DropboxUpload } from '../../../lib/backend';
import { attemptDelete, DeleteResult } from './attemptDelete';

interface UseDropboxUploads {
  uploads: DropboxUpload[];
  loading: boolean;
  error: boolean;
  deleteUpload: (id: number) => Promise<DeleteResult>;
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

  const deleteUpload = async (id: number): Promise<DeleteResult> => {
    if (isDeleting) return 'skipped';
    setIsDeleting(true);
    const outcome = await attemptDelete(() => backend.deleteDropboxUpload(id));
    if (outcome.kind === 'deleted') {
      setUploads((prev) => prev.filter((u) => u.id !== id));
    } else if (outcome.kind === 'signedOut') {
      redirectOnError(outcome.error);
    }
    setIsDeleting(false);
    return outcome.kind;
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
    deleteUpload,
    loadMore,
    hasMore,
  };
}
