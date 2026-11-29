import fs from 'node:fs';
import path from 'node:path';

// The free AI credits gift is removed after 4 December 2026; bought credits
// keep using this folder, so nothing in it may import from the gift's.
describe('the credit-paid upload rule', () => {
  const dir = __dirname;
  const sources = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => ({
      name,
      text: fs.readFileSync(path.join(dir, name), 'utf8'),
    }));

  it('has sources to check', () => {
    expect(sources.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        'boughtCredits.ts',
        'creditConversionMarker.ts',
        'creditPaidMonthCards.ts',
        'creditPaidUpload.ts',
      ])
    );
  });

  it.each([
    'boughtCredits.ts',
    'boughtCreditsFunding.ts',
    'creditConversionMarker.ts',
    'creditPaidMonthCards.ts',
    'creditPaidUpload.ts',
  ])('keeps %s free of imports from the gift folder', (name) => {
    const text = sources.find((source) => source.name === name)?.text ?? '';
    const imports = [...text.matchAll(/from\s+'([^']+)'/g)].map(
      (match) => match[1]
    );
    expect(imports.filter((target) => target.includes('/gift/'))).toEqual([]);
  });
});
