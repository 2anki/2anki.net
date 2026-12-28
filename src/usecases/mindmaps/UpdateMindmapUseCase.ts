import {
  hasAnkifyAccess,
  AnkifyAccessUser,
  AnkifyAccessSubscription,
} from '../../lib/ankify/access';
import { MindmapRepositoryInterface } from '../../data_layer/MindmapRepository';
import Mindmaps, { MindmapsId } from '../../data_layer/public/Mindmaps';
import { MindmapData, MindmapImageMeta } from './MindmapData';
import { isOwnedMindmapImageKey } from './mindmapImageKey';
import { UsersId } from '../../data_layer/public/Users';
import { HttpCodedError } from '../../lib/errors/HttpCodedError';

import { MindmapLimitError } from './CreateMindmapUseCase';

export { MindmapLimitError };

export const FREE_NODE_LIMIT = 50;
export const SUBSCRIBER_NODE_LIMIT = 250;
// A tree has one link fewer than its nodes; four a node leaves room for every
// cross-link a person draws while the card export stays a bounded walk.
export const MAX_LINKS_PER_NODE = 4;

export class MindmapTooManyLinksError extends HttpCodedError {
  constructor() {
    super('Mind map has too many links', 400, 'mindmap_too_many_links');
  }
}

export function resolveNodeLimit(
  hasUnlimited: boolean,
  isPaying: boolean
): number | null {
  if (hasUnlimited) return null;
  return isPaying ? SUBSCRIBER_NODE_LIMIT : FREE_NODE_LIMIT;
}

const LEGACY_PREFIX = '/api/mindmaps/images/';
const S3_KEY_PREFIX = 'mindmaps/';

function sanitizeImageUrl(
  image: MindmapImageMeta,
  userId: UsersId,
  mapId: MindmapsId
): MindmapImageMeta {
  const { url } = image;
  if (url == null) {
    return { ...image, missing: true, url: null };
  }
  if (url.startsWith(LEGACY_PREFIX)) {
    return {
      url: null,
      width: image.width,
      height: image.height,
      missing: true,
    };
  }
  const owner = { userId, mapId };
  if (url.startsWith(S3_KEY_PREFIX)) {
    if (!isOwnedMindmapImageKey(url, owner)) {
      return {
        url: null,
        width: image.width,
        height: image.height,
        missing: true,
      };
    }
    return { ...image, url };
  }
  const s3KeyMatch = url.match(/[?#]/);
  const rawPath = s3KeyMatch != null ? url.slice(0, s3KeyMatch.index) : url;
  const keyStart = rawPath.indexOf(S3_KEY_PREFIX);
  if (keyStart !== -1) {
    const s3Key = rawPath.slice(keyStart);
    if (!isOwnedMindmapImageKey(s3Key, owner)) {
      return {
        url: null,
        width: image.width,
        height: image.height,
        missing: true,
      };
    }
    return { ...image, url: s3Key };
  }
  return { url: null, width: image.width, height: image.height, missing: true };
}

function isUnsignedImage(image: MindmapImageMeta | undefined): boolean {
  return image?.url == null && image?.missing === true;
}

function storedKeysByNode(
  stored: Mindmaps | null,
  userId: UsersId,
  mapId: MindmapsId
): Map<string, string> {
  const keys = new Map<string, string>();
  const nodes = (stored?.data as MindmapData | undefined)?.nodes;
  if (!Array.isArray(nodes)) return keys;
  for (const node of nodes) {
    const url = node?.image?.url;
    if (
      typeof url === 'string' &&
      isOwnedMindmapImageKey(url, { userId, mapId })
    ) {
      keys.set(node.id, url);
    }
  }
  return keys;
}

function sanitizeData(
  data: MindmapData,
  userId: UsersId,
  mapId: MindmapsId,
  storedKeys: Map<string, string>
): MindmapData {
  const nodeIds = new Set(data.nodes.map((node) => node.id));
  return {
    ...data,
    nodes: data.nodes.map((node) => {
      if (node.image == null) return node;
      const storedKey = storedKeys.get(node.id);
      if (storedKey != null && isUnsignedImage(node.image)) {
        const { width, height } = node.image;
        return { ...node, image: { url: storedKey, width, height } };
      }
      return { ...node, image: sanitizeImageUrl(node.image, userId, mapId) };
    }),
    edges: distinctLinks(data.edges).filter(
      (edge) => nodeIds.has(edge.source) && nodeIds.has(edge.target)
    ),
  };
}

function distinctLinks(edges: MindmapData['edges']): MindmapData['edges'] {
  const seen = new Set<string>();
  return edges.filter((edge) => {
    const key = JSON.stringify([edge.source, edge.target]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// A map saved before the link limit keeps the links it has, and each node added
// to it brings the links any node may have: an edit is refused only when it
// adds links past that.
function linkAllowance(stored: Mindmaps | null, nodeCount: number): number {
  const fresh = nodeCount * MAX_LINKS_PER_NODE;
  const data = stored?.data as Partial<MindmapData> | undefined;
  if (!Array.isArray(data?.nodes) || !Array.isArray(data?.edges)) return fresh;
  const nodeIds = new Set(data.nodes.map((node) => node?.id));
  const storedLinks = distinctLinks(data.edges).filter(
    (edge) => nodeIds.has(edge?.source) && nodeIds.has(edge?.target)
  ).length;
  const addedNodes = Math.max(0, nodeCount - data.nodes.length);
  return Math.max(fresh, storedLinks + addedNodes * MAX_LINKS_PER_NODE);
}

interface UpdateInput {
  id: MindmapsId;
  userId: UsersId;
  title?: string;
  data?: MindmapData;
  user: AnkifyAccessUser;
  subscriptions: AnkifyAccessSubscription[];
  autoSyncProductId?: string;
  isPaying: boolean;
}

export class UpdateMindmapUseCase {
  constructor(private readonly repo: MindmapRepositoryInterface) {}

  async execute(input: UpdateInput): Promise<Mindmaps | null> {
    const {
      id,
      userId,
      title,
      data,
      user,
      subscriptions,
      autoSyncProductId = '',
      isPaying,
    } = input;
    const hasUnlimited = hasAnkifyAccess(
      user,
      subscriptions,
      autoSyncProductId
    );
    const nodeLimit = resolveNodeLimit(hasUnlimited, isPaying);

    if (nodeLimit != null && data != null && data.nodes.length > nodeLimit) {
      throw new MindmapLimitError(nodeLimit);
    }

    const patch: Partial<Pick<Mindmaps, 'title' | 'data'>> = {};
    if (title != null) patch.title = title;
    if (data != null) {
      const storedKeys = data.nodes.some((node) => isUnsignedImage(node.image))
        ? storedKeysByNode(await this.repo.findById(id, userId), userId, id)
        : new Map<string, string>();
      const sanitized = sanitizeData(data, userId, id, storedKeys);
      const nodeCount = sanitized.nodes.length;
      if (
        sanitized.edges.length > nodeCount * MAX_LINKS_PER_NODE &&
        sanitized.edges.length >
          linkAllowance(await this.repo.findById(id, userId), nodeCount)
      ) {
        throw new MindmapTooManyLinksError();
      }
      patch.data = sanitized;
    }

    return this.repo.update(id, userId, patch);
  }
}
