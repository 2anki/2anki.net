import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildHomeHtml,
  emitHomePage,
  findUnstyledClasses,
  HOME_FILE,
  LANGUAGE_GUARD_SCRIPT,
} from './prerenderHomePage';
import { renderHomePage } from '../src/prerender/renderHomePage';

const SHELL = readFileSync(resolve(__dirname, '../index.html'), 'utf8');

function guardResult(languages: string[], saved: string | null = null) {
  const attributes: Record<string, string> = {};
  runInNewContext(LANGUAGE_GUARD_SCRIPT, {
    localStorage: { getItem: () => saved },
    navigator: { languages, language: languages[0] },
    document: {
      documentElement: {
        setAttribute: (name: string, value: string) => {
          attributes[name] = value;
        },
      },
    },
  });
  return attributes['data-home-prerender'] ?? 'shown';
}

describe('the prerendered home page', () => {
  let page: string;

  beforeAll(async () => {
    page = await renderHomePage();
  }, 60_000);

  it('carries the heading, the questions and the links a crawler reads', () => {
    const text = page.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');

    expect(page.match(/<h1\b/g)).toHaveLength(1);
    expect(text).toContain('Turn notes into Anki cards');
    expect(page.match(/<details\b/g)?.length).toBeGreaterThan(3);
    expect(page).toMatch(/<a\b[^>]*href="\/notion-to-anki/);
  });

  it('leaves the head of index.html, title and description included, as it is', () => {
    const html = buildHomeHtml(SHELL, page);
    const head = (source: string) => source.slice(0, source.indexOf('</head>'));

    expect(head(html)).toBe(head(SHELL));
    expect(html).toContain(page);
  });

  it('refuses a shell whose root is not empty', () => {
    expect(() => buildHomeHtml('<div id="root">x</div>', page)).toThrow(
      /no empty #root/
    );
  });
});

describe('emitHomePage', () => {
  let buildDir: string;

  beforeAll(() => {
    buildDir = mkdtempSync(join(tmpdir(), 'home-prerender-'));
    mkdirSync(join(buildDir, 'assets'));
    writeFileSync(join(buildDir, 'index.html'), SHELL);
  });

  afterAll(() => {
    rmSync(buildDir, { recursive: true, force: true });
  });

  it('fails the build when the linked CSS does not style the page', async () => {
    await expect(emitHomePage(buildDir)).rejects.toThrow(
      /no rule in the linked CSS/
    );
    expect(readFileSync(join(buildDir, 'index.html'), 'utf8')).toBe(SHELL);
    expect(existsSync(join(buildDir, HOME_FILE))).toBe(false);
  }, 60_000);

  it('names the classes the CSS has no rule for', () => {
    expect(findUnstyledClasses('<p class="a b">', '.a{color:red}')).toEqual([
      'b',
    ]);
  });
});

describe('the language guard', () => {
  it.each([[['en-US', 'en']], [['nb-NO', 'en']], [['ko-KR']]])(
    'shows the English text to a browser set to %j',
    (languages) => {
      expect(guardResult(languages)).toBe('shown');
    }
  );

  it.each([[['de-DE', 'en']], [['nb-NO', 'fr']], [['zh-CN']]])(
    'hides it from a browser set to %j',
    (languages) => {
      expect(guardResult(languages)).toBe('off');
    }
  );

  it('follows the saved language over the browser', () => {
    expect(guardResult(['en-US'], 'ja')).toBe('off');
    expect(guardResult(['de-DE'], 'en')).toBe('shown');
  });
});
