import { CHUNK_SIZE, chunkHtmlByDetails } from './ClaudeService';

const toggle = (body: string) =>
  `<details><summary>Q</summary>${body}</details>`;

function togglesOfLength(target: number): string {
  const unit = toggle('x'.repeat(180));
  return unit.repeat(Math.ceil(target / unit.length));
}

const paragraph = (words: number) => `<p>${'word '.repeat(words).trim()}.</p>`;

function sectionsOfLength(target: number): string {
  let html = '';
  for (let i = 0; html.length < target; i += 1) {
    html += `<h2>Section ${i}</h2>${paragraph(120).repeat(4)}`;
  }
  return html;
}

describe('chunkHtmlByDetails', () => {
  it('returns a single chunk for input that fits in one', () => {
    const html = togglesOfLength(CHUNK_SIZE - 1_000);
    expect(chunkHtmlByDetails(html)).toEqual([html]);
  });

  it('loses and repeats nothing', () => {
    for (const html of [
      togglesOfLength(120_000),
      sectionsOfLength(70_000),
      'x'.repeat(50_000),
    ]) {
      expect(chunkHtmlByDetails(html).join('')).toBe(html);
    }
  });

  it('never sends a chunk longer than the chunk size', () => {
    for (const html of [
      togglesOfLength(350_000),
      sectionsOfLength(70_000),
      'x'.repeat(50_000),
    ]) {
      for (const chunk of chunkHtmlByDetails(html)) {
        expect(chunk.length).toBeLessThanOrEqual(CHUNK_SIZE);
      }
    }
  });

  it('cuts a long document into chunks of about the same size', () => {
    const html = sectionsOfLength(20_000);
    const chunks = chunkHtmlByDetails(html);
    expect(chunks).toHaveLength(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeGreaterThan(html.length / 4);
    }
  });

  it('ends every chunk of a toggle document at the end of a toggle', () => {
    const chunks = chunkHtmlByDetails(togglesOfLength(120_000));
    for (const chunk of chunks.slice(0, -1)) {
      expect(chunk.endsWith('</details>')).toBe(true);
    }
  });

  it.each([
    ['a paragraph end', paragraph(400).repeat(5)],
    [
      'a heading',
      `${paragraph(400).repeat(3)}<h3>Detail</h3>${paragraph(400).repeat(2)}`,
    ],
  ])(
    'ends a chunk after an earlier toggle rather than at %s inside the next toggle',
    (_boundary, longAnswer) => {
      const firstCard = toggle(paragraph(500));
      const longCard = toggle(longAnswer);
      const html = firstCard + longCard + togglesOfLength(11_000);

      const chunks = chunkHtmlByDetails(html);

      expect(chunks[0]).toBe(firstCard);
      expect(chunks[1].startsWith(longCard)).toBe(true);
    }
  );

  it('reads an upper-case toggle close as a close, so the next long toggle is still kept whole', () => {
    const upperCaseCard = `<DETAILS><summary>Q</summary>${paragraph(100)}</DETAILS>`;
    const firstCard = toggle(paragraph(300));
    const longCard = toggle(paragraph(400).repeat(5));
    const html = upperCaseCard + firstCard + longCard + togglesOfLength(11_000);

    const chunks = chunkHtmlByDetails(html);

    expect(chunks[0]).toBe(upperCaseCard + firstCard);
    expect(chunks[1].startsWith(longCard)).toBe(true);
  });

  it('starts every later chunk of a document with headings at a heading', () => {
    const chunks = chunkHtmlByDetails(sectionsOfLength(70_000));
    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks.slice(1)) {
      expect(chunk.startsWith('<h2>')).toBe(true);
    }
  });

  it('ends a chunk at the end of a paragraph when there is no heading', () => {
    const chunks = chunkHtmlByDetails(paragraph(150).repeat(40));
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks.slice(0, -1)) {
      expect(chunk.endsWith('</p>')).toBe(true);
    }
  });

  it('ends a chunk of plain text at the end of a sentence', () => {
    const chunks = chunkHtmlByDetails(
      'One short sentence here. '.repeat(1_200)
    );
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks.slice(0, -1)) {
      expect(chunk.endsWith('. ')).toBe(true);
    }
  });

  it('cuts a document past 300,000 characters at the same size as a shorter one', () => {
    const html = togglesOfLength(330_000);
    const chunks = chunkHtmlByDetails(html);
    expect(chunks).toHaveLength(Math.ceil(html.length / CHUNK_SIZE));
    for (const chunk of chunks.slice(0, -1)) {
      expect(chunk.length).toBeGreaterThan(CHUNK_SIZE / 2);
    }
  });

  it('ends a chunk inside one long paragraph at a sentence end, not mid-sentence', () => {
    const html = `<p>${'The heart has four chambers. '.repeat(1_000)}</p>`;
    const chunks = chunkHtmlByDetails(html);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks.slice(0, -1)) {
      expect(chunk.endsWith('chambers. ')).toBe(true);
    }
  });

  it('does not cut inside a tag when nothing better is in reach', () => {
    const image = `<img src="${'a'.repeat(900)}.png" alt="">`;
    const chunks = chunkHtmlByDetails(image.repeat(40));
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.startsWith('<img ')).toBe(true);
      expect(chunk.endsWith('>')).toBe(true);
    }
  });
});
