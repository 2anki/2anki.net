import { describe, expect, it } from 'vitest';
import appStyles from './NativeAppPage.module.css?raw';

describe('NativeAppPage styles', () => {
  it('composes its layout from its own stylesheet, not the home page one', () => {
    const sources = [
      ...appStyles.matchAll(/composes:[^;]*from\s+'([^']+)'/g),
    ].map((match) => match[1]);

    expect(sources.length).toBeGreaterThan(0);
    expect(new Set(sources)).toEqual(new Set(['./NativeAppLayout.module.css']));
  });
});
