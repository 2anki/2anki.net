import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';

import {
  hashSourceKey,
  uploadIdentityFingerprint,
} from '../lib/anki/uploadCardIdentity';
import { DeckParser } from '../lib/parser/DeckParser';
import type Note from '../lib/parser/Note';
import CardOption from '../lib/parser/Settings/CardOption';
import Workspace from '../lib/parser/WorkSpace';
import {
  type Baseline,
  BASELINE_PATH,
  type BaselineCard,
  type BaselineModules,
  type BaselineRun,
  cardShape,
  EDITED_FINGERPRINT,
  fixtureFiles,
  ledgerOf,
  parseUpload,
  type RunSpec,
  runSpecs,
  shortHash,
} from './uploadGuidBaseline';

export const REPO_ROOT = path.resolve(__dirname, '../..');

export const RUN_TIMEOUT_MS = 30_000;

export const MAIN_ERA_FINGERPRINT = 'the fingerprint of the front main shipped';

const RE_RECORD =
  'the guid baseline is stale: re-record it, see scripts/upload-guid-baseline/record.ts';

export const baseline = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, BASELINE_PATH), 'utf8')
) as Baseline;

export const branch: BaselineModules = {
  DeckParser,
  CardOption,
  Workspace,
  hashSourceKey,
  uploadIdentityFingerprint,
};

export const fixtures = fixtureFiles(REPO_ROOT, Object.keys(baseline.fixtures));

export const specs = runSpecs(fixtures);

const specByKey = new Map(specs.map((spec) => [spec.key, spec]));

export function specFor(key: string): RunSpec {
  const spec = specByKey.get(key);
  if (spec == null) throw new Error(RE_RECORD);
  return spec;
}

function baseKey(key: string): string {
  return key.replace(/#\d+$/, '');
}

function sharesItsOldFront(cards: BaselineCard[], index: number): boolean {
  const key = baseKey(cards[index].key);
  return cards.filter((card) => baseKey(card.key) === key).length > 1;
}

export function mainLedger(
  spec: RunSpec,
  expected: BaselineRun,
  cards: Note[]
) {
  return ledgerOf(
    hashSourceKey(path.basename(spec.file.name)),
    expected.cards.map((stored, index) => ({
      key: stored.key,
      guid: stored.first,
      fingerprint:
        stored.leaked == null
          ? uploadIdentityFingerprint(cards[index])
          : MAIN_ERA_FINGERPRINT,
    }))
  );
}

function expectSameAsMainOrForked(
  guids: string[],
  expected: BaselineRun,
  pick: (card: BaselineCard) => string | undefined
) {
  expected.cards.forEach((stored, index) => {
    if (stored.leaked != null && sharesItsOldFront(expected.cards, index)) {
      expect(guids.filter((guid) => guid === guids[index])).toHaveLength(1);
    } else {
      expect(guids[index]).toBe(pick(stored));
    }
  });
}

async function checkCards(spec: RunSpec, expected: BaselineRun) {
  const first = await parseUpload(branch, spec.file, spec.options, {});
  expect(first.cards).toHaveLength(expected.cards.length);

  first.cards.forEach((card, index) => {
    const stored = expected.cards[index];
    expect(card.guid ?? '').toBe(stored.first);
    if (stored.leaked == null) {
      expect(card.guidFront).toBeUndefined();
      expect(cardShape(card)).toBe(stored.card);
      return;
    }
    expect([card.name, card.back, card.answer].join('')).not.toContain(
      '{{type:'
    );
    expect(card).toMatchObject({ cloze: true, enableInput: false, answer: '' });
    expect(shortHash(card.guidFront ?? '')).toBe(stored.leaked.front);
    expect(shortHash(card.back)).toBe(stored.leaked.back);
  });

  if (!spec.reuploads) return;

  const replay = await parseUpload(
    branch,
    spec.file,
    spec.options,
    mainLedger(spec, expected, first.cards)
  );
  expectSameAsMainOrForked(
    replay.cards.map((card) => card.guid ?? ''),
    expected,
    (stored) => stored.replay
  );

  const edited = await parseUpload(
    branch,
    spec.file,
    spec.options,
    ledgerOf(
      hashSourceKey(path.basename(spec.file.name)),
      expected.cards.map((stored) => ({
        key: stored.key,
        guid: stored.first,
        fingerprint: EDITED_FINGERPRINT,
      }))
    )
  );
  expectSameAsMainOrForked(
    edited.cards.map((card) => card.guid ?? ''),
    expected,
    (stored) => stored.edited
  );
}

export async function checkRecordedRun(key: string): Promise<void> {
  const spec = specFor(key);
  const expected = baseline.runs[key];
  if ('error' in expected) {
    const failure = await parseUpload(branch, spec.file, spec.options, {})
      .then(() => 'no error')
      .catch((error: Error) => error.constructor.name);
    expect(failure).toBe(expected.error);
    return;
  }
  await checkCards(spec, expected);
}
