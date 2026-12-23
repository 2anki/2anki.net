import * as cheerio from 'cheerio';
import type { AnyNode, Element, ParentNode } from 'domhandler';
import { splitMultiToggleLists } from './splitMultiToggleLists';

const READS_PER_ITEM_LIMIT = 20;
const LARGE_TEST_TIMEOUT_MS = 120_000;

function toggleItem(index: number): string {
  return `<li><details><summary>Q${index}</summary><p>A${index}</p></details></li>`;
}

function range(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index);
}

function findLinkProblems(parent: ParentNode): string[] {
  const problems: string[] = [];
  const pending: ParentNode[] = [parent];

  while (pending.length > 0) {
    const node = pending.pop() as ParentNode;
    node.children.forEach((child: AnyNode, index: number) => {
      if (child.parent !== node) problems.push(`parent of child ${index}`);
      if (child.prev !== (node.children[index - 1] ?? null))
        problems.push(`prev of child ${index}`);
      if (child.next !== (node.children[index + 1] ?? null))
        problems.push(`next of child ${index}`);
      if ('children' in child) pending.push(child);
    });
  }

  return problems;
}

function countChildReads(parents: ParentNode[]): () => number {
  let reads = 0;
  for (const parent of parents) {
    parent.children = new Proxy(parent.children, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
        return Reflect.get(target, key, receiver);
      },
    });
  }
  return () => reads;
}

function splitCountingReads(
  dom: cheerio.CheerioAPI,
  parents: ParentNode[]
): number {
  const reads = countChildReads(parents);
  splitMultiToggleLists(dom);
  return reads();
}

describe('splitMultiToggleLists on large inputs', () => {
  it(
    'splits 100k toggles in one list into 100k lists in linear time',
    () => {
      const count = 100_000;
      const dom = cheerio.load(
        `<ul id="questions" class="toggle" data-topic="biology">${range(count).map(toggleItem).join('')}</ul>`
      );

      const list = dom('ul.toggle').get(0) as Element;
      const reads = splitCountingReads(dom, [list, list.parent as ParentNode]);

      const lists = dom('ul.toggle').toArray();
      expect(lists.length).toBe(count);
      expect(lists[0].attribs).toEqual({
        id: 'questions',
        class: 'toggle',
        'data-topic': 'biology',
      });
      expect(dom('ul[id]').length).toBe(1);
      expect(dom('body').html()).toBe(
        range(count)
          .map((index) =>
            index === 0
              ? `<ul id="questions" class="toggle" data-topic="biology">${toggleItem(0)}</ul>`
              : `<ul class="toggle" data-topic="biology">${toggleItem(index)}</ul>`
          )
          .join('')
      );
      expect(findLinkProblems(dom.root().get(0) as ParentNode)).toEqual([]);
      expect(reads).toBeLessThan(READS_PER_ITEM_LIMIT * count);
    },
    LARGE_TEST_TIMEOUT_MS
  );

  it(
    'splits 50k two-toggle lists under one parent in linear time',
    () => {
      const count = 50_000;
      const dom = cheerio.load(
        range(count)
          .map(
            (index) =>
              `<ul class="toggle">${toggleItem(2 * index)}${toggleItem(2 * index + 1)}</ul>`
          )
          .join('')
      );

      const reads = splitCountingReads(dom, [dom('body').get(0) as ParentNode]);

      expect(dom('body').html()).toBe(
        range(2 * count)
          .map((index) => `<ul class="toggle">${toggleItem(index)}</ul>`)
          .join('')
      );
      expect(findLinkProblems(dom.root().get(0) as ParentNode)).toEqual([]);
      expect(reads).toBeLessThan(READS_PER_ITEM_LIMIT * 2 * count);
    },
    LARGE_TEST_TIMEOUT_MS
  );

  it('keeps whitespace and other non-item nodes in the original list', () => {
    const indent = '\n  ';
    const dom = cheerio.load(
      `<div><p>before</p><ul class="toggle" id="q">${indent}${toggleItem(0)}${indent}<!-- note -->${indent}<li>Extra</li>${indent}${toggleItem(1)}${indent}${toggleItem(2)}\n</ul><p>after</p></div>`
    );

    splitMultiToggleLists(dom);

    expect(dom('div').html()).toBe(
      `<p>before</p><ul class="toggle" id="q">${indent}${toggleItem(0)}${indent}<!-- note -->${indent}<li>Extra</li>${indent}${indent}\n</ul><ul class="toggle">${toggleItem(1)}</ul><ul class="toggle">${toggleItem(2)}</ul><p>after</p>`
    );
    expect(findLinkProblems(dom.root().get(0) as ParentNode)).toEqual([]);
  });
});
