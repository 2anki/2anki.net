import fs from 'node:fs';
import path from 'node:path';

import { setupTests } from '../../test/configure-jest';
import {
  BASELINE_OPTIONS,
  type BaselineFile,
  type BaselineModules,
  type BaselineRun,
  contentKey,
  EDITED_FINGERPRINT,
  fixtureFiles,
  ledgerOf,
  parseUpload,
  SYNTHETIC_FILES,
} from '../../test/uploadGuidBaseline';
import {
  hashSourceKey,
  uploadIdentityFingerprint,
} from '../anki/uploadCardIdentity';
import { extractApkg } from '../../services/ApkgPreviewService/extractApkg';
import { parseCollection } from '../../services/ApkgPreviewService/parseCollection';
import CardOption from './Settings/CardOption';
import { DeckParser } from './DeckParser';
import Workspace from './WorkSpace';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const RUN_TIMEOUT_MS = 30_000;

interface Baseline {
  recordedFrom: string;
  runs: Record<string, BaselineRun | { error: string }>;
  anonymousApkgGuids: Record<string, string[]>;
}

const baseline = JSON.parse(
  fs.readFileSync(
    path.join(REPO_ROOT, 'src/test/fixtures/upload-guid-baseline.json'),
    'utf8'
  )
) as Baseline;

const branch: BaselineModules = {
  DeckParser,
  CardOption,
  Workspace,
  hashSourceKey,
  uploadIdentityFingerprint,
};

const MAIN_ERA_LEAKED_FINGERPRINT = 'main shipped {{type:Input}} here';

beforeEach(() => setupTests());

const files = [...fixtureFiles(REPO_ROOT), ...SYNTHETIC_FILES];
const runs = files.flatMap((file) =>
  Object.entries(BASELINE_OPTIONS).map(([combo, options]) => ({
    runKey: `${file.name} :: ${combo}`,
    file,
    options,
  }))
);

function exceptLeaked(guids: string[], leaked: number[]): string[] {
  return guids.map((guid, index) => (leaked.includes(index) ? '' : guid));
}

async function check(
  runKey: string,
  file: BaselineFile,
  options: Record<string, string>
) {
  const expected = baseline.runs[runKey];
  if ('error' in expected) {
    const failure = await parseUpload(branch, file, options, {}).then(
      () => null,
      (error: Error) => error.constructor.name
    );
    expect(failure).toBe(expected.error);
    return;
  }

  const first = await parseUpload(branch, file, options, {});
  const leaked = first.cards.flatMap(({ card }, index) =>
    card.guidFront == null ? [] : [index]
  );
  expect(leaked).toEqual(expected.leaked);
  expect(
    first.cards.map(({ deckName, card }) => contentKey(deckName, card))
  ).toEqual(expected.cards.map((card) => card.contentKey));
  expect(first.cards.map(({ card }) => card.guid ?? '')).toEqual(
    expected.cards.map((card) => card.first)
  );

  const sourceKeyHash = hashSourceKey(path.basename(file.name));
  const mainLedger = ledgerOf(
    sourceKeyHash,
    expected.cards.map((stored, index) => ({
      key: stored.key,
      guid: stored.first,
      fingerprint: expected.leaked.includes(index)
        ? MAIN_ERA_LEAKED_FINGERPRINT
        : uploadIdentityFingerprint(first.cards[index].card),
    }))
  );
  const replay = await parseUpload(branch, file, options, mainLedger);
  expect(
    exceptLeaked(
      replay.cards.map(({ card }) => card.guid ?? ''),
      expected.leaked
    )
  ).toEqual(
    exceptLeaked(
      expected.cards.map((card) => card.replay),
      expected.leaked
    )
  );

  const editedLedger = ledgerOf(
    sourceKeyHash,
    expected.cards.map((stored) => ({
      key: stored.key,
      guid: stored.first,
      fingerprint: EDITED_FINGERPRINT,
    }))
  );
  const edited = await parseUpload(branch, file, options, editedLedger);
  expect(
    exceptLeaked(
      edited.cards.map(({ card }) => card.guid ?? ''),
      expected.leaked
    )
  ).toEqual(
    exceptLeaked(
      expected.cards.map((card) => card.edited),
      expected.leaked
    )
  );
}

describe(`upload guids match what main issued (${baseline.recordedFrom.slice(0, 12)})`, () => {
  it('covers every fixture and option combination the baseline recorded', () => {
    expect(runs.map((run) => run.runKey).sort()).toEqual(
      Object.keys(baseline.runs).sort()
    );
  });

  it.each(runs)(
    '$runKey: first upload, re-upload and re-upload with every answer edited',
    async ({ runKey, file, options }) => {
      await check(runKey, file, options);
    },
    RUN_TIMEOUT_MS
  );
});

describe('a sibling toggle beside the fixed cloze card', () => {
  const sibling = SYNTHETIC_FILES.find(
    (file) => file.name === 'synthetic-sibling.html'
  ) as BaselineFile;

  it('keeps the guid main gave it when its answer is edited on a re-upload with saved guids, and the fixed card updates its note in place', async () => {
    const expected = baseline.runs[
      'synthetic-sibling.html :: inputClozeOn'
    ] as BaselineRun;
    const first = await parseUpload(
      branch,
      sibling,
      BASELINE_OPTIONS.inputClozeOn,
      {}
    );
    const savedOnMain = ledgerOf(
      hashSourceKey('synthetic-sibling.html'),
      expected.cards.map((stored, index) => ({
        key: stored.key,
        guid: stored.first,
        fingerprint:
          index === 0
            ? MAIN_ERA_LEAKED_FINGERPRINT
            : 'the sibling answer before the edit',
      }))
    );

    const reupload = await parseUpload(
      branch,
      sibling,
      BASELINE_OPTIONS.inputClozeOn,
      savedOnMain
    );

    expect(first.cards[1].card.guidFront).toBeUndefined();
    expect(reupload.cards[0].card.mod).toBeGreaterThan(1);
    expect(reupload.cards.map(({ card }) => card.guid)).toEqual([
      expected.cards[0].first,
      expected.cards[1].first,
    ]);
  });
});

const describeWithPython = process.env.SKIP_CREATE_DECK
  ? describe.skip
  : describe;

describeWithPython('signed-out .apkg guids match what main issued', () => {
  it.each(SYNTHETIC_FILES.map((file) => ({ name: file.name, file })))(
    '$name',
    async ({ file }) => {
      const workspace = new Workspace(true, 'fs');
      const name = path.basename(file.name);
      const parser = new DeckParser({
        name,
        settings: new CardOption({
          cherry: 'false',
          'embed-images': 'false',
          ...BASELINE_OPTIONS.inputClozeOn,
        }),
        files: [{ name, contents: file.contents }],
        noLimits: true,
        workspace,
      });
      const archive = await extractApkg(await parser.build(workspace));
      const collection = parseCollection(archive.collectionBuffer, null);

      expect(
        [...collection.notes.values()].map((note) => note.guid).sort()
      ).toEqual(baseline.anonymousApkgGuids[`${file.name} :: inputClozeOn`]);
    },
    RUN_TIMEOUT_MS
  );
});
