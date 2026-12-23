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

// A marker that sits beside the toggles of a list, not inside one, belongs to
// every toggle of that list, also after the list was split into one per toggle.
// One that shares its item with a plain toggle is not spread to the others.
export function collectMarkersBesideToggles(
  dom: CheerioAPI,
  origins: SplitOrigins
): SectionTagMap {
  const tagsByOrigin: SectionTagMap = new Map();
  dom('ul.toggle del').each((_i: number, elem: Element) => {
    const list = nearestToggleOwner(dom, elem);
    if (!list || dom(elem).parentsUntil(list).filter('details').length > 0) {
      return;
    }
    if (sharesItemWithPlainToggle(dom, elem, list)) {
      return;
    }
    const origin = origins.get(list) ?? list;
    const tags = sanitizeTags(dom(elem).text().split(','));
    tagsByOrigin.set(origin, [...(tagsByOrigin.get(origin) ?? []), ...tags]);
  });

  const tagsByList: SectionTagMap = new Map();
  if (tagsByOrigin.size === 0) {
    return tagsByList;
  }
  dom('ul.toggle').each((_i: number, list: Element) => {
    const tags = tagsByOrigin.get(origins.get(list) ?? list);
    if (tags != null) {
      tagsByList.set(list, tags);
    }
  });
  return tagsByList;
}

function sharesItemWithPlainToggle(
  dom: CheerioAPI,
  marker: Element,
  list: Element
): boolean {
  const item = dom(marker).parentsUntil(list).last().get(0);
  const toggle = item && firstDescendantTag(item, TOGGLE_TAGS);
  return toggle != null && !dom(toggle).hasClass('toggle');
}
