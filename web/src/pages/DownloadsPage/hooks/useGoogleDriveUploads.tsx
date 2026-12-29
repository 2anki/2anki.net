import { useState, useEffect } from 'react';

import { redirectOnError } from '../../../components/shared/redirectOnError';
import Backend, { GoogleDriveUpload } from '../../../lib/backend';
import { attemptDelete } from './attemptDelete';

interface UseGoogleDriveUploads {
  uploads: GoogleDriveUpload[];
  loading: boolean;
  error: boolean;
  failedDeleteId: string | null;
  deleteUpload: (id: string) => Promise<void>;
  loadMore: () => Promise<void>;
  hasMore: boolean;
}

const PAGE_SIZE = 10;
const LOAD_MORE_SIZE = 20;

export default function useGoogleDriveUploads(
  backend: Backend
): UseGoogleDriveUploads {
  const [uploads, setUploads] = useState<GoogleDriveUpload[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [failedDeleteId, setFailedDeleteId] = useState<string | null>(null);

  useEffect(() => {
    backend
      .getGoogleDriveUploads(0)
      .then((data) => {
        setUploads(data);
        setHasMore(data.length >= PAGE_SIZE);
      })
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, [backend]);

  const deleteUpload = async (id: string) => {
    if (isDeleting) return;
    setIsDeleting(true);
    setFailedDeleteId(null);
    const outcome = await attemptDelete(() =>
      backend.deleteGoogleDriveUpload(id)
    );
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
      const data = await backend.getGoogleDriveUploads(nextOffset);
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
