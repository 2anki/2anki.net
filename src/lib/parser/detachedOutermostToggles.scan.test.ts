import { Document, Element } from 'domhandler';
import type { ParentNode } from 'domhandler';

import { detachedOutermostToggles } from './detachedOutermostToggles';

interface Chain {
  documentRoot: Document;
  wrapper: Element;
  toggles: Element[];
  parentReads: () => number;
}

function detachedChain(depth: number): Chain {
  let reads = 0;
  const watch = (node: Element) => {
    let parent: ParentNode | null = node.parent;
    Object.defineProperty(node, 'parent', {
      configurable: true,
      get() {
        reads += 1;
        return parent;
      },
      set(next: ParentNode | null) {
        parent = next;
      },
    });
  };

  const wrapper = new Element('ul', { class: 'toggle' }, []);
  const toggles: Element[] = [wrapper];
  let parent: Element = wrapper;
  for (let level = 0; level < depth; level++) {
    const toggle = new Element('details', { class: 'toggle' }, []);
    toggle.parent = parent;
    parent.children.push(toggle);
    toggles.push(toggle);
    parent = toggle;
  }
  toggles.forEach(watch);
  reads = 0;
  return {
    documentRoot: new Document([]),
    wrapper,
    toggles,
    parentReads: () => reads,
  };
}

describe('detachedOutermostToggles parent reads', () => {
  it.each([200, 1_600])(
    'reads each node parent at most once over a detached chain %i deep',
    (depth) => {
      const chain = detachedChain(depth);
      const found = detachedOutermostToggles(chain.documentRoot, chain.toggles);
      expect(found).toEqual([chain.wrapper]);
      expect(chain.parentReads()).toBeGreaterThan(0);
      expect(chain.parentReads()).toBeLessThanOrEqual(chain.toggles.length);
    }
  );

  it('reads each parent at most once when the deepest toggle is listed first', () => {
    const chain = detachedChain(1_600);
    const found = detachedOutermostToggles(
      chain.documentRoot,
      [...chain.toggles].reverse()
    );
    expect(found).toEqual([chain.wrapper]);
    expect(chain.parentReads()).toBeGreaterThan(0);
    expect(chain.parentReads()).toBeLessThanOrEqual(chain.toggles.length);
  });
});
