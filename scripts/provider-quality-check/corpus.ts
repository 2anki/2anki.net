import fs from 'node:fs';
import path from 'node:path';

export interface Fixture {
  id: string;
  kind: string;
  cardStyle?: string;
}

export interface LoadedFixture extends Fixture {
  html: string;
}

export const CORPUS_DIR = path.join(__dirname, 'corpus');

export const CORPUS: readonly Fixture[] = [
  { id: 'plain-notes', kind: 'plain paragraphs' },
  { id: 'table', kind: 'a table, one row per element' },
  { id: 'cloze-facts', kind: 'cloze-friendly facts', cardStyle: 'cloze' },
  { id: 'vocabulary', kind: 'a language vocabulary list' },
  { id: 'toggles', kind: 'Notion toggles as questions and answers' },
  { id: 'math', kind: 'formulas with inline math' },
  { id: 'invented-island', kind: 'invented facts no model can know' },
  { id: 'long-networking', kind: 'a long document sent as several chunks' },
];

export function selectFixtures(ids: string[] | undefined): Fixture[] {
  if (ids == null) return [...CORPUS];
  return ids.map((id) => {
    const fixture = CORPUS.find((entry) => entry.id === id);
    if (fixture == null) throw new Error(`Unknown fixture: ${id}`);
    return fixture;
  });
}

export function loadFixture(
  fixture: Fixture,
  corpusDir: string = CORPUS_DIR
): LoadedFixture {
  const html = fs.readFileSync(
    path.join(corpusDir, `${fixture.id}.html`),
    'utf8'
  );
  return { ...fixture, html };
}
