export const MINDMAP_FILE_UNREADABLE = 'MindmapFileUnreadableError';

export class MindmapFileUnreadableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = MINDMAP_FILE_UNREADABLE;
  }
}
