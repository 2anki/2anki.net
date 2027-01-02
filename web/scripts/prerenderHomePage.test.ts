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
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildHomeHtml,
  DROP_GUARD_SCRIPT,
  emitHomePage,
  findUnstyledClasses,
  HOME_FILE,
  LANGUAGE_GUARD_SCRIPT,
  renderBuiltHomePage,
} from './prerenderHomePage';
import { APP_HANDLES_DROPS_EVENT } from '../src/lib/upload/appHandlesDropsEvent';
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

const FORM_CONTROLS =
  'form, button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

function operableControls(html: string): string[] {
  const { document } = new JSDOM(html).window;
  return [...document.querySelectorAll(`.pre-home :is(${FORM_CONTROLS})`)]
    .filter((control) => control.closest('[inert]') == null)
    .map((control) => control.id || control.outerHTML);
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
  });

  it('keeps the keyboard and the mouse off the file input', () => {
    const { document } = new JSDOM(buildHomeHtml(SHELL, page)).window;
    const fileInput = document.getElementById('pakker');

    expect(fileInput?.getAttribute('type')).toBe('file');
    expect(fileInput?.closest('form')?.hasAttribute('inert')).toBe(true);
    expect(
      document.querySelector('label[for="pakker"]')?.closest('[inert]')
    ).not.toBeNull();
  });

  it('leaves no control operable but the connector address, which only has to be read', () => {
    expect(operableControls(buildHomeHtml(SHELL, page))).toEqual([
      'home-connector-url',
    ]);
  });

  it.each(['Show answer', 'Copy', 'Cloze'])(
    'makes the %s button inert',
    (name) => {
      const { document } = new JSDOM(buildHomeHtml(SHELL, page)).window;
      const button = [...document.querySelectorAll('button')].find(
        (candidate) => candidate.textContent === name
      );

      expect(button?.hasAttribute('inert')).toBe(true);
    }
  );

  it('makes the AI checkbox and the label that toggles it inert', () => {
    const { document } = new JSDOM(buildHomeHtml(SHELL, page)).window;
    const checkbox = document.querySelector('input[type="checkbox"]');

    expect(checkbox?.hasAttribute('inert')).toBe(true);
    expect(checkbox?.closest('label')?.hasAttribute('inert')).toBe(true);
  });

  it('keeps links, questions and headings usable', () => {
    const { document } = new JSDOM(buildHomeHtml(SHELL, page)).window;
    const live = [
      ...document.querySelectorAll('.pre-home :is(a, summary, h1, h2)'),
    ];

    expect(live.length).toBeGreaterThan(20);
    expect(live.filter((element) => element.closest('[inert]'))).toEqual([]);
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

  it('writes home.html with the heading and leaves index.html as it was', async () => {
    const page = await renderBuiltHomePage();
    const classes = [...page.matchAll(/\bclass="([^"]*)"/g)].flatMap(
      ([, value]) => value.split(/\s+/).filter((name) => name !== '')
    );
    const shell = SHELL.replace(
      '</head>',
      () => '<link rel="stylesheet" href="/assets/index-test.css"></head>'
    );
    writeFileSync(join(buildDir, 'index.html'), shell);
    writeFileSync(
      join(buildDir, 'assets', 'index-test.css'),
      classes.map((name) => `.${name}{}`).join('')
    );

    await expect(emitHomePage(buildDir)).resolves.toBe(HOME_FILE);

    const home = readFileSync(join(buildDir, HOME_FILE), 'utf8');
    const { document } = new JSDOM(home).window;
    expect(document.querySelector('#root h1')?.textContent).toBe(
      'Turn notes into Anki cards'
    );
    expect(operableControls(home)).toEqual(['home-connector-url']);
    expect(readFileSync(join(buildDir, 'index.html'), 'utf8')).toBe(shell);
  }, 60_000);

  it('names the classes the CSS has no rule for', () => {
    expect(findUnstyledClasses('<p class="a b">', '.a{color:red}')).toEqual([
      'b',
    ]);
  });
});

describe('the drop guard', () => {
  function guardedWindow() {
    const { window } = new JSDOM(buildHomeHtml(SHELL, '<p>page</p>'), {
      runScripts: 'outside-only',
    });
    window.eval(DROP_GUARD_SCRIPT);
    return window;
  }

  function drag(window: JSDOM['window'], type: string) {
    const event = new window.Event(type, { bubbles: true, cancelable: true });
    const dataTransfer = { dropEffect: 'copy' };
    Object.assign(event, { dataTransfer });
    window.document.querySelector('.pre-home p')?.dispatchEvent(event);
    return { prevented: event.defaultPrevented, dataTransfer };
  }

  it('is part of the page, ahead of the upload form', () => {
    const html = buildHomeHtml(SHELL, '<form></form>');

    expect(html).toContain(DROP_GUARD_SCRIPT);
    expect(html.indexOf(DROP_GUARD_SCRIPT)).toBeLessThan(html.indexOf('<form'));
  });

  it.each(['dragover', 'drop'])(
    'stops the browser opening a file on an early %s',
    (type) => {
      const { prevented, dataTransfer } = drag(guardedWindow(), type);

      expect(prevented).toBe(true);
      expect(dataTransfer.dropEffect).toBe('none');
    }
  );

  it('leaves a drag something else already handles alone', () => {
    const window = guardedWindow();
    window.document.body.addEventListener('dragover', (event) =>
      event.preventDefault()
    );

    expect(drag(window, 'dragover').dataTransfer.dropEffect).toBe('copy');
  });

  it.each(['dragover', 'drop'])(
    'lets %s through once the app handles drops',
    (type) => {
      const window = guardedWindow();
      window.dispatchEvent(new window.Event(APP_HANDLES_DROPS_EVENT));

      const { prevented, dataTransfer } = drag(window, type);

      expect(prevented).toBe(false);
      expect(dataTransfer.dropEffect).toBe('copy');
    }
  );
});

describe('the language guard', () => {
  it.each([[['en-US', 'en']], [['nb-NO', 'en']], [['ko-KR']]])(
    'shows the English text to a browser set to %j',
    (languages) => {
      expect(guardResult(languages)).toBe('shown');
    }
  );

  it.each([
    [['de-DE', 'en']],
    [['nb-NO', 'fr']],
    [['zh-CN']],
    [['zh-TW', 'en']],
  ])('hides it from a browser set to %j', (languages) => {
    expect(guardResult(languages)).toBe('off');
  });

  it('follows the saved language over the browser', () => {
    expect(guardResult(['en-US'], 'ja')).toBe('off');
    expect(guardResult(['de-DE'], 'en')).toBe('shown');
  });
});
