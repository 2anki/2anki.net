import { describe, expect, it } from 'vitest';
import { ownValue } from './ownValue';

const TABLE: Readonly<Record<string, string>> = { png: 'image/png' };

describe('ownValue', () => {
  it('returns the value stored under an own key', () => {
    expect(ownValue(TABLE, 'png')).toBe('image/png');
  });

  it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty'])(
    'returns undefined for %s instead of reading Object.prototype',
    (key) => {
      expect(ownValue(TABLE, key)).toBeUndefined();
    }
  );
});
