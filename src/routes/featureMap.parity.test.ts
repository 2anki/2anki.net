import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const REPO_ROOT = join(__dirname, '../..');
const WEB_SRC = join(REPO_ROOT, 'web/src');
const SERVER_SRC = join(REPO_ROOT, 'src');
const ROUTES_DIR = join(SERVER_SRC, 'routes');
const APP_TSX = join(WEB_SRC, 'App.tsx');
const FEATURE_MAP_DIR = join(REPO_ROOT, '.claude/skills/verify-2anki/features');
const FEATURE_MAP_INDEX = join(FEATURE_MAP_DIR, 'README.md');
const NOT_MAPPED_HEADING = '## Not mapped';
const DEV_ONLY_PREFIX = '/dev/';
const ROUTE_TAG = /<Route\b|<\/Route>/g;
const ENTRY_FILES_HEADING = '## Entry files';
const API_ROUTES_HEADING = '## API routes';
const REQUIRED_FEATURE_SECTIONS = [
  API_ROUTES_HEADING,
  ENTRY_FILES_HEADING,
  '## How to verify',
];
const WRAPPER_COMPONENTS = new Set(['Navigate']);

interface AppRoute {
  path: string;
  ancestors: string[];
  component: string | undefined;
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

const elementComponent = (tag: string): string | undefined => {
  const element = tag.slice(tag.indexOf('element='));
  return [...element.matchAll(/<([A-Z]\w*)/g)]
    .map((match) => match[1])
    .find((name) => !WRAPPER_COMPONENTS.has(name));
};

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
        component: /\belement=/.test(tag) ? elementComponent(tag) : undefined,
      });
    }
    if (!tag.trimEnd().endsWith('/')) open.push(resolved);
  }
  return routes;
};

const readAppImports = (source: string): Map<string, string> => {
  const imports = new Map<string, string>();
  const patterns = [
    /const (\w+) = lazy(?:WithRetry|Preloadable)\(\s*\(\)\s*=>\s*import\('(\.\/[^']+)'\)/g,
    /import (\w+) from '(\.\/[^']+)'/g,
    /import \{ (\w+) \} from '(\.\/[^']+)'/g,
  ];
  for (const pattern of patterns) {
    for (const [, name, specifier] of source.matchAll(pattern)) {
      imports.set(name, join('web/src', specifier));
    }
  }
  return imports;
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

const rowFeatureFile = (row: string): string =>
  /\]\(\.\/([^)]+\.md)\)/.exec(row)?.[1] ?? '';

const routeColumn = (row: string): string => row.split('|')[2] ?? '';

const sectionBody = (source: string, heading: string): string => {
  const at = source.indexOf(`\n${heading}\n`);
  if (at === -1) return '';
  const body = source.slice(at + heading.length + 2);
  const next = body.search(/\n## /);
  return next === -1 ? body : body.slice(0, next);
};

const bulletCodes = (section: string): string[] =>
  section
    .split('\n')
    .map((line) => /^- `([^`]+)`/.exec(line.trim())?.[1])
    .filter((code): code is string => code != null);

const appSource = readFileSync(APP_TSX, 'utf8');
const appRoutes = readAppRoutes(appSource);
const appRoutePaths = appRoutes.map((route) => route.path);
const appImports = readAppImports(appSource);
const { mappedText, notMappedText } = splitIndex(
  readFileSync(FEATURE_MAP_INDEX, 'utf8')
);
const rows = featureTableRows(mappedText);
const featureOfRoute = new Map(
  rows.flatMap((row) =>
    backtickedPaths(routeColumn(row)).map(
      (route) => [route, rowFeatureFile(row)] as const
    )
  )
);
const mappedRoutes = new Set(featureOfRoute.keys());
const notMappedRoutes = new Set(backtickedPaths(notMappedText));
const listed = (path: string): boolean =>
  mappedRoutes.has(path) || notMappedRoutes.has(path);
const featureFiles = [...new Set(rows.map(rowFeatureFile))];
const readFeature = (file: string): string => {
  const full = join(FEATURE_MAP_DIR, file);
  return existsSync(full) ? readFileSync(full, 'utf8') : '';
};
const entryFilesOf = (file: string): string[] =>
  bulletCodes(sectionBody(readFeature(file), ENTRY_FILES_HEADING)).map(
    (entry) => entry.replace(/\/$/, '')
  );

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

  it('reads the page a route renders through requireAuth', () => {
    const [route] = readAppRoutes(
      '<Route path="/x" element={requireAuth(<XPage setError={fn} />)} />'
    );
    expect(route.component).toBe('XPage');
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

const pageOf = (route: string): string | undefined => {
  const component = appRoutes.find((entry) => entry.path === route)?.component;
  return component == null ? undefined : appImports.get(component);
};

const coveredBy = (page: string, entries: string[]): boolean =>
  entries.some(
    (entry) =>
      page === entry ||
      page.startsWith(`${entry}/`) ||
      entry.replace(/\.tsx?$/, '') === page
  );

describe('feature map pages', () => {
  const routesWithPages = [...mappedRoutes].filter(
    (route) => pageOf(route) != null
  );

  it('resolves the page of most mapped routes', () => {
    expect(routesWithPages.length).toBeGreaterThan(mappedRoutes.size / 2);
  });

  it.each(routesWithPages)(
    "the page behind %s is in its feature's Entry files",
    (route) => {
      const page = pageOf(route) ?? '';
      const entries = entryFilesOf(featureOfRoute.get(route) ?? '');
      expect(
        coveredBy(page, entries)
          ? page
          : `${page} (not in ${entries.join(', ')})`
      ).toBe(page);
    }
  );
});

const serverSourceFiles = sourceFiles(SERVER_SRC);
const routeSources = sourceFiles(ROUTES_DIR).map((file) =>
  readFileSync(file, 'utf8')
);
const pathConstants = new Map(
  serverSourceFiles.flatMap((file) =>
    [
      ...readFileSync(file, 'utf8').matchAll(
        /\bconst ([A-Z][A-Z0-9_]*) = '(\/[^']*)'/g
      ),
    ].map(([, name, value]) => [name, value] as const)
  )
);

const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, (char) => `\\${char}`);

const isDeclared = (method: string, path: string): boolean => {
  const names = [...pathConstants]
    .filter(([, value]) => value === path)
    .map(([name]) => name);
  const target = [`['"]${escapeRegExp(path)}['"]`, ...names].join('|');
  const declaration = new RegExp(
    String.raw`\brouter\.${method.toLowerCase()}\(\s*(?:${target})(?!\w)`
  );
  return routeSources.some((source) => declaration.test(source));
};

describe('feature map API routes', () => {
  it.each([
    ['POST', '/api/upload/file', true],
    ['GET', '/api/upload/file', false],
    ['POST', '/api/image-occlusion/photo-to-deck', true],
    ['POST', '/mcp', true],
  ])('reads %s %s as declared: %s', (method, path, expected) => {
    expect(isDeclared(method, path)).toBe(expected);
  });

  const apiRoutes = featureFiles.flatMap((file) =>
    bulletCodes(sectionBody(readFeature(file), API_ROUTES_HEADING)).map(
      (route) => [file, route] as const
    )
  );

  it.each(apiRoutes)('%s: %s is declared in src/routes', (_file, route) => {
    const [method, path] = route.split(' ');
    expect(isDeclared(method ?? '', path ?? '')).toBe(true);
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
    const source = readFeature(file);
    const missing = REQUIRED_FEATURE_SECTIONS.filter(
      (heading) => !source.includes(`\n${heading}\n`)
    );
    expect(missing).toEqual([]);
  });

  it.each(featureFiles)('%s lists at least one entry file', (file) => {
    expect(entryFilesOf(file).length).toBeGreaterThan(0);
  });

  it.each(
    featureFiles.flatMap((file) =>
      entryFilesOf(file).map((entry) => [file, entry] as const)
    )
  )('%s: entry file %s exists', (_file, entry) => {
    expect(existsSync(join(REPO_ROOT, entry))).toBe(true);
  });
});
