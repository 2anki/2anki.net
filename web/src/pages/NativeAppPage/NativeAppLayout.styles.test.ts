import { describe, expect, it } from 'vitest';
import appStyles from './NativeAppPage.module.css?raw';
import layoutStyles from './NativeAppLayout.module.css?raw';

const composedClassNames = [
  ...appStyles.matchAll(/composes:\s*([^;]*?)\s+from\s+'[^']+'/g),
].flatMap((match) => match[1].split(/\s+/));

const definedClassNames = new Set(
  [...layoutStyles.matchAll(/\.([A-Za-z][\w-]*)\s*[{,:]/g)].map(
    (match) => match[1]
  )
);

describe('NativeAppLayout styles', () => {
  it('defines every class the /app page composes from it', () => {
    expect(composedClassNames.length).toBeGreaterThan(0);
    const undefinedClassNames = composedClassNames.filter(
      (name) => !definedClassNames.has(name)
    );
    expect(undefinedClassNames).toEqual([]);
  });

  it('does not depend on the home page stylesheet', () => {
    expect(layoutStyles).not.toMatch(/HomePage/);
  });
});
