import fs from 'node:fs';
import path from 'node:path';

import { chunkHtmlByDetails } from '../../src/lib/claude/ClaudeService';
import { BUILT_CARD_MODEL_PROVIDERS } from '../../src/lib/claude/providers/builtCardModelProviders';
import { CORPUS, CORPUS_DIR, loadFixture, selectFixtures } from './corpus';
import { QUALITY_CHECK_PROVIDERS } from './providers';

describe('corpus', () => {
  it('has one committed file for every fixture and no stray files', () => {
    const files = fs
      .readdirSync(CORPUS_DIR)
      .filter((file) => file.endsWith('.html'))
      .sort();

    expect(files).toEqual(CORPUS.map((fixture) => `${fixture.id}.html`).sort());
  });

  it('sends the long fixture as more than one chunk', () => {
    const long = loadFixture(selectFixtures(['long-networking'])[0]);

    expect(chunkHtmlByDetails(long.html).length).toBeGreaterThan(1);
  });

  it('refuses an unknown fixture id', () => {
    expect(() => selectFixtures(['nope'])).toThrow(/Unknown fixture: nope/);
  });

  it('keeps the corpus small enough to read at a glance', () => {
    const bytes = CORPUS.map(
      (fixture) => fs.statSync(path.join(CORPUS_DIR, `${fixture.id}.html`)).size
    );

    expect(bytes.reduce((total, size) => total + size, 0)).toBeLessThan(40_000);
  });
});

describe('QUALITY_CHECK_PROVIDERS', () => {
  it('checks exactly the providers the product has built', () => {
    expect([...QUALITY_CHECK_PROVIDERS.keys()]).toEqual([
      ...BUILT_CARD_MODEL_PROVIDERS.keys(),
    ]);
  });
});
