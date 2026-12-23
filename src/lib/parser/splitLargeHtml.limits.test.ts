import { splitLargeHtml } from './splitLargeHtml';

function page(children: string): string {
  return `<html><body><div class="page-body">${children}</div></body></html>`;
}

function toggle(n: number): string {
  return `<ul class="toggle"><li><details><summary>Front ${n}</summary><p>Back ${n} ${'x'.repeat(40)}</p></details></li></ul>`;
}

describe('splitLargeHtml limits', () => {
  it('splits a wrapper with 200,000 direct children without overflowing the stack', () => {
    const children = '<p>a paragraph of text here</p>'.repeat(200_000);
    const html = page(`<div class="column">${children}</div>`);

    const parts = splitLargeHtml(html, {
      aboveBytes: 1_000_000,
      chunkBytes: 1_000_000,
    });

    expect(parts).not.toBeNull();
    expect(parts!.length).toBe(Math.ceil(children.length / 1_000_000));
    const paragraphs = parts!.join('').split('<p>').length - 1;
    expect(paragraphs).toBe(200_000);
  });

  it('declines quickly on 10,000 nested divs around more than 12 MB', () => {
    const depth = 10_000;
    const content = Array.from({ length: 90_000 }, (_, i) => toggle(i)).join(
      ''
    );
    const html = page(
      `${'<div>'.repeat(depth)}${content}${'</div>'.repeat(depth)}`
    );
    expect(html.length).toBeGreaterThan(12_000_000);

    const started = Date.now();
    const parts = splitLargeHtml(html);
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(10_000);
    expect(parts).toBeNull();
  }, 30_000);

  describe('nested wrappers', () => {
    const small = { aboveBytes: 100, chunkBytes: 200 };
    const toggles = Array.from({ length: 12 }, (_, i) => toggle(i)).join('');
    const nested = (depth: number) =>
      page(`${'<div>'.repeat(depth)}${toggles}${'</div>'.repeat(depth)}`);

    it('cuts through eight levels of wrappers', () => {
      const parts = splitLargeHtml(nested(8), small);

      expect(parts).not.toBeNull();
      expect(parts!.length).toBeGreaterThan(2);
      for (const part of parts!) {
        expect(part.split('<div').length).toBe(part.split('</div>').length);
      }
    });

    it('keeps a wrapper nine levels deep whole', () => {
      expect(splitLargeHtml(nested(9), small)).toBeNull();
    });
  });

  it('keeps a wrapper whole when its opening tag is over 64 KB', () => {
    const open = `<div data-x="${'y'.repeat(70_000)}">`;
    const toggles = Array.from({ length: 12 }, (_, i) => toggle(i)).join('');
    const html = page(`${toggle(100)}${open}${toggles}</div>${toggle(101)}`);

    const parts = splitLargeHtml(html, { aboveBytes: 100, chunkBytes: 200 });

    expect(parts).not.toBeNull();
    const holding = parts!.filter((part) => part.includes('Front 0<'));
    expect(holding).toHaveLength(1);
    expect(holding[0]).toContain(`${open}${toggles}</div>`);
  });

  describe('a page with no element larger than a slice', () => {
    const a = '<p>aaaaaaaaaaaaaaaaaaaa</p>';
    const b = '<div class="x"><p>bbbbbbbbbbbbbbbbbb</p></div>';
    const c = '<hr>';
    const d = '<ul><li>dddddddddddddddddddddddddddddddd</li></ul>';
    const prefix = '<html><body><div class="page-body">';
    const suffix = '</div></body></html>';

    it('gives the same slices as splitting between top level elements', () => {
      const html = `${prefix}${a}text ${b}${c}${d}${a} tail${suffix}`;

      expect(splitLargeHtml(html, { aboveBytes: 50, chunkBytes: 60 })).toEqual([
        `${prefix}${a}${suffix}`,
        `${prefix}text ${b}${c}${suffix}`,
        `${prefix}${d}${suffix}`,
        `${prefix}${a} tail${suffix}`,
      ]);
    });
  });
});
