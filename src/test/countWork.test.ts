import * as cheerio from 'cheerio';

import { countWork } from './countWork';

const nativeSplice = Array.prototype.splice;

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

  it('leaves arrays and parsed nodes as it found them', () => {
    countWork(() => () => undefined);

    const dom = cheerio.load(list(3));
    expect(
      Object.prototype.hasOwnProperty.call(dom('ul').get(0), 'children')
    ).toBe(true);
    expect(Array.prototype.splice).toBe(nativeSplice);
  });
});
