import type { CheerioAPI } from 'cheerio';
import type { Element } from 'domhandler';

import sanitizeTags from '../anki/sanitizeTags';
import type { SplitOrigins } from './splitMultiToggleLists';
import { firstDescendantTag } from './helpers/firstDescendantTag';
import { TOGGLE_TAGS } from './oneListPerToggle';

export type SectionTagMap = Map<Element, string[]>;

function nearestToggleOwner(
  dom: CheerioAPI,
  delElement: Element
): Element | undefined {
  return dom(delElement).parents('ul.toggle').first().get(0);
}

export function collectAndStripSectionMarkers(dom: CheerioAPI): SectionTagMap {
  const owners: SectionTagMap = new Map();

  dom('ul.toggle del').each((_i: number, elem: Element) => {
    const owner = nearestToggleOwner(dom, elem);
    if (!owner) {
      return;
    }
    const tags = sanitizeTags(dom(elem).text().split(','));
    const existing = owners.get(owner) ?? [];
    owners.set(owner, [...existing, ...tags]);

    const wrapper = dom(elem).parent();
    dom(elem).remove();
    if (wrapper.is('p') && wrapper.text().trim() === '') {
      wrapper.remove();
    }
  });

  return owners;
}

export function collectSectionMarkers(dom: CheerioAPI): SectionTagMap {
  const owners: SectionTagMap = new Map();

  dom('ul.toggle del').each((_i: number, elem: Element) => {
    const owner = dom(elem).parents('details').first().get(0);
    if (!owner) {
      return;
    }
    const tags = sanitizeTags(dom(elem).text().split(','));
    owners.set(owner, [...(owners.get(owner) ?? []), ...tags]);
  });

  return owners;
}

export function enclosingToggleSectionTags(
  dom: CheerioAPI,
  element: Element,
  owners: SectionTagMap
): string[] {
  const collected: string[] = [];
  dom(element)
    .parents('details')
    .each((_i: number, ancestor: Element) => {
      collected.push(...(owners.get(ancestor) ?? []));
    });
  return [...new Set(collected)];
}

export function ancestorSectionTags(
  dom: CheerioAPI,
  toggle: Element,
  owners: SectionTagMap
): string[] {
  const collected: string[] = [];
  dom(toggle)
    .parents('ul.toggle')
    .each((_i: number, ancestor: Element) => {
      const tags = owners.get(ancestor);
      if (tags) {
        collected.push(...tags);
      }
    });
  return [...new Set(collected)];
}

export interface MarkersBesideToggles {
  // For toggles deeper in the list, which its markers always reached.
  all: SectionTagMap;
  // For the toggle a list holds directly: a marker that shares an item with a
  // toggle is not about the other items.
  inOwnItem: SectionTagMap;
}

// A marker that sits beside the toggles of a list, not inside one, belongs to
// the toggles of that list, also after it was split into one list per toggle.
export function collectMarkersBesideToggles(
  dom: CheerioAPI,
  origins: SplitOrigins
): MarkersBesideToggles {
  const allByOrigin: SectionTagMap = new Map();
  const inOwnItemByOrigin: SectionTagMap = new Map();
  const itemHoldsToggle = new Map<Element, boolean>();

  dom('ul.toggle del').each((_i: number, elem: Element) => {
    const list = nearestToggleOwner(dom, elem);
    if (!list || dom(elem).parentsUntil(list).filter('details').length > 0) {
      return;
    }
    const origin = origins.get(list) ?? list;
    const tags = sanitizeTags(dom(elem).text().split(','));
    addTags(allByOrigin, origin, tags);

    const item = dom(elem).parentsUntil(list).last().get(0);
    if (item == null) {
      return;
    }
    if (!itemHoldsToggle.has(item)) {
      itemHoldsToggle.set(item, firstDescendantTag(item, TOGGLE_TAGS) != null);
    }
    if (!itemHoldsToggle.get(item)) {
      addTags(inOwnItemByOrigin, origin, tags);
    }
  });

  return {
    all: tagsPerList(dom, origins, allByOrigin),
    inOwnItem: tagsPerList(dom, origins, inOwnItemByOrigin),
  };
}

function addTags(map: SectionTagMap, key: Element, tags: string[]): void {
  const known = map.get(key);
  if (known == null) {
    map.set(key, [...tags]);
    return;
  }
  known.push(...tags);
}

function tagsPerList(
  dom: CheerioAPI,
  origins: SplitOrigins,
  tagsByOrigin: SectionTagMap
): SectionTagMap {
  const tagsByList: SectionTagMap = new Map();
  if (tagsByOrigin.size === 0) {
    return tagsByList;
  }
  const uniqueByOrigin = new Map(
    [...tagsByOrigin].map(([origin, tags]) => [origin, [...new Set(tags)]])
  );
  dom('ul.toggle').each((_i: number, list: Element) => {
    const tags = uniqueByOrigin.get(origins.get(list) ?? list);
    if (tags != null) {
      tagsByList.set(list, tags);
    }
  });
  return tagsByList;
}
