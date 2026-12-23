import { isOwnedMindmapImageKey } from './mindmapImageKey';
import { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';

const OWNER = {
  userId: 42 as UsersId,
  mapId: '3f2b8c1e-6d4a-4f0e-9b7a-1c2d3e4f5a6b' as MindmapsId,
};
const OWN_FOLDER = `mindmaps/42/${OWNER.mapId}`;

describe('isOwnedMindmapImageKey', () => {
  it('accepts the key shape the image upload writes', () => {
    expect(
      isOwnedMindmapImageKey(
        `${OWN_FOLDER}/9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d.webp`,
        OWNER
      )
    ).toBe(true);
  });

  it.each([
    `mindmaps/7/${OWNER.mapId}/x.png`,
    `mindmaps/420/${OWNER.mapId}/x.png`,
    'mindmaps/42/another-map/x.png',
    `${OWN_FOLDER}/../../7/m/x.png`,
    `${OWN_FOLDER}/..`,
    `${OWN_FOLDER}/.hidden.png`,
    `${OWN_FOLDER}/%2e%2e%2fx.png`,
    `${OWN_FOLDER}/a\\b.png`,
    `${OWN_FOLDER}/`,
    `${OWN_FOLDER}/sub/x.png`,
    `/${OWN_FOLDER}/x.png`,
    `https://bucket.example.com/${OWN_FOLDER}/x.png`,
  ])('refuses %s', (key) => {
    expect(isOwnedMindmapImageKey(key, OWNER)).toBe(false);
  });
});
