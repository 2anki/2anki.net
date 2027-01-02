import { featuredNoteTypeRank } from '../../lib/featuredNoteTypeIds';
import { isCommunityTemplate } from '../../lib/isCommunityTemplate';

export interface GalleryCatalogEntry {
  id: string;
  name: string;
  description: string;
  baseType: string;
  tags: string[];
}

export interface GalleryCollections<T extends GalleryCatalogEntry> {
  saved: T[];
  community: T[];
  official: T[];
  starters: T[];
}

export function groupGalleryNoteTypes<T extends GalleryCatalogEntry>(
  defaults: T[],
  conversions: T[],
  user: {
    templates: T[];
    hiddenIds: string[];
  } = { templates: [], hiddenIds: [] }
): GalleryCollections<T> {
  const seen = new Set<string>();
  function unique(items: T[]) {
    return items.filter((item) => {
      if (!item?.id || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }
  const saved = unique(user.templates);
  for (const id of user.hiddenIds) seen.add(id);
  const published = unique(conversions);
  const editor = unique(defaults);
  const byFeatured = (left: T, right: T) =>
    featuredNoteTypeRank(left.id) - featuredNoteTypeRank(right.id);
  return {
    saved: saved.reverse(),
    community: [...editor, ...published]
      .filter(isCommunityTemplate)
      .sort(byFeatured),
    starters: editor.filter((item) => !isCommunityTemplate(item)),
    official: published
      .filter((item) => !isCommunityTemplate(item))
      .sort(byFeatured),
  };
}
