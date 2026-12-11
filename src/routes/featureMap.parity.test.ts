import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const APP_TSX = join(__dirname, '../../web/src/App.tsx');
const FEATURE_MAP_DIR = join(
  __dirname,
  '../../.claude/skills/verify-2anki/features'
);
const FEATURE_MAP_INDEX = join(FEATURE_MAP_DIR, 'README.md');
const NOT_MAPPED_HEADING = '## Not mapped';
const DEV_ONLY_PREFIX = '/dev/';
const REQUIRED_FEATURE_SECTIONS = [
  '## Sub-features',
  '## How to get to it (user POV)',
  '## Driving it',
  '## Who reaches it',
  '## Gotchas',
];

const appSource = readFileSync(APP_TSX, 'utf8');
const indexSource = readFileSync(FEATURE_MAP_INDEX, 'utf8');

const absoluteAppRoutes = (source: string): string[] =>
  [...source.matchAll(/<Route\s+path="(\/[^"]*)"/g)]
    .map((match) => match[1])
    .filter((route) => !route.startsWith(DEV_ONLY_PREFIX));

const routeTagCount = (source: string): number =>
  [...source.matchAll(/<Route\s/g)].length -
  [...source.matchAll(/<Route\s+index\b/g)].length;

const pathFirstRouteTagCount = (source: string): number =>
  [...source.matchAll(/<Route\s+path="/g)].length;

const backtickedPaths = (text: string): string[] =>
  [...text.matchAll(/`(\/[^`\s]*)`/g)].map((match) => match[1]);

const splitIndex = (source: string) => {
  const notMappedAt = source.indexOf(NOT_MAPPED_HEADING);
  if (notMappedAt === -1) {
    throw new Error(`${FEATURE_MAP_INDEX} has no "${NOT_MAPPED_HEADING}"`);
  }
  return {
    mappedText: source.slice(0, notMappedAt),
    notMappedText: source.slice(notMappedAt),
  };
};

const featureTableRows = (mappedText: string): string[] =>
  mappedText
    .split('\n')
    .filter((line) => line.startsWith('|') && /\]\(\.\/[^)]+\.md\)/.test(line));

const linkedFeatureFiles = (mappedText: string): string[] =>
  [...mappedText.matchAll(/\]\(\.\/([^)]+\.md)\)/g)].map((match) => match[1]);

const routeColumn = (row: string): string => row.split('|')[2] ?? '';

const appRoutes = absoluteAppRoutes(appSource);
const { mappedText, notMappedText } = splitIndex(indexSource);
const mappedRoutes = new Set(
  featureTableRows(mappedText).flatMap((row) =>
    backtickedPaths(routeColumn(row))
  )
);
const notMappedRoutes = new Set(backtickedPaths(notMappedText));
const featureFiles = [...new Set(linkedFeatureFiles(mappedText))];

describe('feature map covers the SPA route table', () => {
  it('reads every <Route> that declares a path first', () => {
    expect(pathFirstRouteTagCount(appSource)).toBe(routeTagCount(appSource));
    expect(appRoutes.length).toBeGreaterThan(60);
  });

  it.each(appRoutes)(
    '%s is mapped to a feature or listed under Not mapped',
    (route) => {
      expect(mappedRoutes.has(route) || notMappedRoutes.has(route)).toBe(true);
    }
  );

  it.each([...mappedRoutes])(
    'mapped route %s still exists in App.tsx',
    (route) => {
      expect(appRoutes).toContain(route);
    }
  );

  it.each([...notMappedRoutes])(
    'Not mapped entry %s still exists in App.tsx',
    (route) => {
      expect(appRoutes).toContain(route);
    }
  );

  it('maps no route twice', () => {
    const both = [...mappedRoutes].filter((route) =>
      notMappedRoutes.has(route)
    );
    expect(both).toEqual([]);
  });
});

describe('feature map files', () => {
  it('links at least ten feature files', () => {
    expect(featureFiles.length).toBeGreaterThanOrEqual(10);
  });

  it.each(featureFiles)('%s exists with every required section', (file) => {
    const featurePath = join(FEATURE_MAP_DIR, file);
    expect(existsSync(featurePath)).toBe(true);
    const source = readFileSync(featurePath, 'utf8');
    const missing = REQUIRED_FEATURE_SECTIONS.filter(
      (heading) => !source.includes(`\n${heading}`)
    );
    expect(missing).toEqual([]);
  });
});
