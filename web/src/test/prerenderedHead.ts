import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach } from 'vitest';

const SHELL_INDEX_PATH = join(__dirname, '..', '..', 'index.html');
const EXECUTABLE_SCRIPT = 'script:not([type="application/ld+json"])';

export const PRERENDER_ONLY_META_KEYS = [
  'og:image',
  'og:site_name',
  'og:locale',
  'twitter:card',
  'twitter:image',
  'twitter:image:alt',
] as const;

type EmitPrerenderedPages = (buildDir: string) => unknown;

function emittedPage(pathname: string, emit: EmitPrerenderedPages): string {
  const buildDir = mkdtempSync(join(tmpdir(), 'prerendered-head-'));
  try {
    writeFileSync(
      join(buildDir, 'index.html'),
      readFileSync(SHELL_INDEX_PATH, 'utf8')
    );
    emit(buildDir);
    return readFileSync(
      join(buildDir, pathname.replace(/^\//, ''), 'index.html'),
      'utf8'
    );
  } finally {
    rmSync(buildDir, { recursive: true, force: true });
  }
}

export function withPrerenderedHead(
  pathname: string,
  emit: EmitPrerenderedPages
): () => HTMLHeadElement {
  let prerendered: HTMLHeadElement | undefined;
  let injected: Element[] = [];

  beforeAll(() => {
    prerendered = new DOMParser().parseFromString(
      emittedPage(pathname, emit),
      'text/html'
    ).head;
  });

  beforeEach(() => {
    injected = Array.from(prerendered?.children ?? [])
      .filter((element) => !element.matches(EXECUTABLE_SCRIPT))
      .map((element) =>
        document.head.appendChild(document.importNode(element, true))
      );
  });

  afterEach(() => {
    for (const element of injected) {
      element.remove();
    }
    injected = [];
  });

  return () => {
    if (prerendered == null) {
      throw new Error(`the prerendered ${pathname} head was not emitted`);
    }
    return prerendered;
  };
}

export function headValues(
  selector: string,
  attribute: string
): (string | null)[] {
  return Array.from(document.head.querySelectorAll(selector), (element) =>
    element.getAttribute(attribute)
  );
}

export function prerenderOnlyMeta(
  head: ParentNode = document.head
): Record<string, (string | null)[]> {
  return Object.fromEntries(
    PRERENDER_ONLY_META_KEYS.map((key) => [
      key,
      Array.from(
        head.querySelectorAll(`meta[property="${key}"], meta[name="${key}"]`),
        (meta) => meta.getAttribute('content')
      ),
    ])
  );
}
