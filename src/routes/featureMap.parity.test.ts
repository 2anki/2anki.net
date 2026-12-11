import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const WEB_SRC = join(__dirname, '../../web/src');
const APP_TSX = join(WEB_SRC, 'App.tsx');
const FEATURE_MAP_DIR = join(
  __dirname,
  '../../.claude/skills/verify-2anki/features'
);
const FEATURE_MAP_INDEX = join(FEATURE_MAP_DIR, 'README.md');
const NOT_MAPPED_HEADING = '## Not mapped';
const DEV_ONLY_PREFIX = '/dev/';
const ROUTE_TAG = /<Route\b|<\/Route>/g;
const REQUIRED_FEATURE_SECTIONS = [
  '## Sub-features',
  '## How to get to it (user POV)',
  '## Driving it',
  '## Who reaches it',
  '## Gotchas',
];

interface AppRoute {
  path: string;
  ancestors: string[];
}

const openingTagEnd = (source: string, from: number): number => {
  let braceDepth = 0;
  let quote = '';
  for (let index = from; index < source.length; index += 1) {
    const char = source[index];
    if (quote !== '') {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '{') {
      braceDepth += 1;
    } else if (char === '}') {
      braceDepth -= 1;
    } else if (char === '>' && braceDepth === 0) {
      return index;
    }
  }
  throw new Error('App.tsx has an unterminated <Route> tag');
};

const resolvePath = (declared: string, parent: string | undefined): string =>
  declared.startsWith('/') || parent == null
    ? declared
    : `${parent}/${declared}`;

const readAppRoutes = (source: string): AppRoute[] => {
  const open: (string | undefined)[] = [];
  const routes: AppRoute[] = [];
  for (const match of source.matchAll(ROUTE_TAG)) {
    if (match[0] === '</Route>') {
      open.pop();
      continue;
    }
    const end = openingTagEnd(source, match.index);
    const tag = source.slice(match.index, end);
    const declared = /\bpath="([^"]+)"/.exec(tag)?.[1];
    if (declared == null && /\bpath\s*=/.test(tag)) {
      throw new Error(`App.tsx route path is not a "literal": ${tag}`);
    }
    const parent = [...open].reverse().find((entry) => entry != null);
    const resolved =
      declared == null || declared === '*'
        ? undefined
        : resolvePath(declared, parent);
    if (resolved != null && !resolved.startsWith(DEV_ONLY_PREFIX)) {
      routes.push({
        path: resolved,
        ancestors: open.filter((entry): entry is string => entry != null),
      });
    }
    if (!tag.trimEnd().endsWith('/')) open.push(resolved);
  }
  return routes;
};

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry) ? [full] : [];
  });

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

const appSource = readFileSync(APP_TSX, 'utf8');
const appRoutes = readAppRoutes(appSource);
const appRoutePaths = appRoutes.map((route) => route.path);
const { mappedText, notMappedText } = splitIndex(
  readFileSync(FEATURE_MAP_INDEX, 'utf8')
);
const mappedRoutes = new Set(
  featureTableRows(mappedText).flatMap((row) =>
    backtickedPaths(routeColumn(row))
  )
);
const notMappedRoutes = new Set(backtickedPaths(notMappedText));
const listed = (path: string): boolean =>
  mappedRoutes.has(path) || notMappedRoutes.has(path);
const featureFiles = [...new Set(linkedFeatureFiles(mappedText))];

describe('feature map covers the SPA route table', () => {
  it('reads the whole route table', () => {
    expect(appRoutePaths.length).toBeGreaterThan(60);
  });

  it('resolves nested routes against their parent', () => {
    expect(appRoutePaths).toContain('/ops/today');
  });

  it.each([
    ['<Route path={paths.upload} element={<Upload />} />'],
    ["<Route path='/upload' element={<Upload />} />"],
  ])('refuses a route path it cannot read: %s', (tag) => {
    expect(() => readAppRoutes(tag)).toThrow('not a "literal"');
  });

  it('finds <Route> declarations in App.tsx only', () => {
    const declaring = sourceFiles(WEB_SRC)
      .filter((file) => /<Route\b/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(WEB_SRC, file));
    expect(declaring).toEqual(['App.tsx']);
  });

  it.each(appRoutes.map((route) => [route.path, route.ancestors] as const))(
    '%s, or a route it is nested in, is mapped or listed under Not mapped',
    (path, ancestors) => {
      expect([path, ...ancestors].some(listed)).toBe(true);
    }
  );

  it.each([...mappedRoutes])(
    'mapped route %s still exists in App.tsx',
    (route) => {
      expect(appRoutePaths).toContain(route);
    }
  );

  it.each([...notMappedRoutes])(
    'Not mapped entry %s still exists in App.tsx',
    (route) => {
      expect(appRoutePaths).toContain(route);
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

  it.each(featureFiles)('%s exists', (file) => {
    expect(existsSync(join(FEATURE_MAP_DIR, file))).toBe(true);
  });

  it.each(featureFiles)('%s has every required section', (file) => {
    const featurePath = join(FEATURE_MAP_DIR, file);
    const source = existsSync(featurePath)
      ? readFileSync(featurePath, 'utf8')
      : '';
    const missing = REQUIRED_FEATURE_SECTIONS.filter(
      (heading) => !source.includes(`\n${heading}`)
    );
    expect(missing).toEqual([]);
  });
});
