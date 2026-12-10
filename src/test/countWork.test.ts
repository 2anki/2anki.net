import * as cheerio from 'cheerio';
import { NodeWithChildren } from 'domhandler';

import { countWork } from './countWork';

const PATCHED_ARRAY_METHODS = [
  'includes',
  'indexOf',
  'lastIndexOf',
  'splice',
] as const;

function patchedPrototypes(): object[] {
  const prototypes: object[] = [NodeWithChildren.prototype];
  let prototype: object | null = Object.getPrototypeOf(
    cheerio.load('<p></p>')('p').get(0)
  );
  while (prototype != null) {
    if (Object.prototype.hasOwnProperty.call(prototype, 'firstChild')) {
      prototypes.push(prototype);
    }
    prototype = Object.getPrototypeOf(prototype);
  }
  return prototypes;
}

function patchableState() {
  return {
    arrayMethods: PATCHED_ARRAY_METHODS.map((method) =>
      Object.getOwnPropertyDescriptor(Array.prototype, method)
    ),
    childrenAccessors: patchedPrototypes().map((prototype) =>
      Object.getOwnPropertyDescriptor(prototype, 'children')
    ),
  };
}

function freshNodeChildren(): PropertyDescriptor | undefined {
  return Object.getOwnPropertyDescriptor(
    cheerio.load(list(3))('ul').get(0),
    'children'
  );
}

function fail(): never {
  throw new Error('stop');
}

function list(items: number): string {
  return `<ul>${'<li>x</li>'.repeat(items)}</ul>`;
}

describe('countWork', () => {
  it('counts the elements a native array search scans', () => {
    const steps = countWork(() => {
      const values = Array.from({ length: 100 }, (_unused, index) => index);
      return () => {
        values.includes(49);
        values.indexOf(-1);
        values.lastIndexOf(90);
      };
    });

    expect(steps).toBe(50 + 100 + 10);
  });

  it('counts the elements a splice shifts', () => {
    const steps = countWork(() => {
      const values = Array.from({ length: 100 }, (_unused, index) => index);
      return () => {
        values.splice(60, 1);
      };
    });

    expect(steps).toBe(40);
  });

  it('counts each read of a parsed node’s children', () => {
    const walkSteps = (items: number) =>
      countWork(() => {
        const dom = cheerio.load(list(items));
        return () => {
          dom('li').toArray();
        };
      });

    expect(walkSteps(200) - walkSteps(100)).toBeGreaterThanOrEqual(100);
  });

  it('counts nothing done while preparing the run', () => {
    const steps = countWork(() => {
      const items = cheerio.load(list(100))('li').toArray();
      items.indexOf(items[99]);
      return () => undefined;
    });

    expect(steps).toBe(0);
  });

  it.each([
    { outcome: 'returns', prepare: () => () => undefined, throws: false },
    { outcome: 'throws from run', prepare: () => fail, throws: true },
    { outcome: 'throws from prepare', prepare: fail, throws: true },
  ])(
    'puts back every patched method and accessor when it $outcome',
    ({ prepare, throws }) => {
      const before = patchableState();

      if (throws) {
        expect(() => countWork(prepare)).toThrow('stop');
      } else {
        expect(countWork(prepare)).toBe(0);
      }

      expect(patchableState()).toStrictEqual(before);
      expect(before.childrenAccessors.length).toBeGreaterThanOrEqual(2);
      expect(freshNodeChildren()).toMatchObject({ writable: true });
      expect(freshNodeChildren()?.get).toBeUndefined();
    }
  );

  it('refuses a run that returns a promise', () => {
    expect(() => countWork(() => async () => undefined)).toThrow(
      'countWork measures synchronous runs only'
    );
  });

  it('refuses to measure inside another measurement', () => {
    expect(() => countWork(() => () => countWork(() => () => {}))).toThrow(
      'countWork cannot measure inside another countWork'
    );
    expect(countWork(() => () => undefined)).toBe(0);
  });
});
