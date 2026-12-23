import { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';

export interface MindmapImageOwner {
  userId: UsersId;
  mapId: MindmapsId;
}

const KEY_ROOT = 'mindmaps';
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function isOwnedMindmapImageKey(
  key: string,
  owner: MindmapImageOwner
): boolean {
  const segments = key.split('/');
  if (segments.length !== 4) return false;
  const [root, keyUserId, keyMapId] = segments;
  return (
    root === KEY_ROOT &&
    keyUserId === String(owner.userId) &&
    keyMapId === String(owner.mapId) &&
    segments.every((segment) => SAFE_SEGMENT.test(segment))
  );
}
