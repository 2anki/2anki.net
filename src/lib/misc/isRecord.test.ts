import { isRecord } from './isRecord';

class Point {
  x = 1;
}

describe('isRecord', () => {
  it.each([
    ['an empty object', {}],
    ['an object with keys', { a: 1 }],
    ['a parsed JSON object', JSON.parse('{"a":[1]}')],
    ['an object with no prototype', Object.create(null)],
    ['a class instance', new Point()],
    ['a Date', new Date(0)],
    ['a Map', new Map()],
  ])('accepts %s', (_label, value) => {
    expect(isRecord(value)).toBe(true);
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty list', []],
    ['a list of objects', [{ a: 1 }]],
    ['a string', 'text'],
    ['a number', 0],
    ['a boolean', true],
    ['a function', () => ({})],
    ['a symbol', Symbol('s')],
    ['a bigint', BigInt(1)],
  ])('rejects %s', (_label, value) => {
    expect(isRecord(value)).toBe(false);
  });
});
