export interface SkippedAiFile {
  name: string;
  reason: string;
}

interface UserUpload {
  id: string;
  size_mb: number;
  owner: number;
  key: string;
  filename: string;
  object_id: string;
  created_at: string | null;
  source: string | null;
  dropped_image_count: number | null;
  image_drop_reason: string | null;
  empty_back_count: number | null;
  cards_held_back?: number | null;
  skipped_ai_files?: SkippedAiFile[] | null;
}

export default UserUpload;
