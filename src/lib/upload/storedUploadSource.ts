import { UploadSource } from './validateUploadSource';

export const MINDMAP_DECK_SOURCE = 'mindmap';

export type StoredUploadSource = UploadSource | typeof MINDMAP_DECK_SOURCE;
