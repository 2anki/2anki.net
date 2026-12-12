import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  BASELINE_PATH,
  type Baseline,
  type BaselineModules,
  fixtureFiles,
  recordRun,
  runSpecs,
  shortHash,
  SYNTHETIC_FILES,
  tableTitles,
  TABLE_IMAGE,
  walkFixtureNames,
} from '../../src/test/uploadGuidBaseline';

const USAGE = `Records what a base commit's parser gives every upload in the guid baseline.

  ANKI_PYTHON=<create_deck venv python> npx tsx scripts/upload-guid-baseline/record.ts <base-commit>

Run it from the repo root with the commit the parser change is measured
against, usually origin/main before the change. It extracts that commit's src/
and create_deck/ into .upload-guid-baseline-base/, runs the same harness
DeckParser.guidBaseline.test.ts runs, writes ${BASELINE_PATH} and removes the
extracted copy. Python is required: the signed-out .apkg guids come from
create_deck.py. Re-record only to move the baseline to a new base commit, and
commit the result with the change it measures.
`;

const repoRoot = process.cwd();
const base = process.argv[2];

function silenceParserLogs(): void {
  console.log = () => {};
  console.debug = () => {};
  console.warn = () => {};
  console.error = () => {};
  console.time = () => {};
}

async function loadModules(tree: string) {
  const parser = await import(path.join(tree, 'src/lib/parser/DeckParser'));
  const options = await import(
    path.join(tree, 'src/lib/parser/Settings/CardOption')
  );
  const workspace = await import(path.join(tree, 'src/lib/parser/WorkSpace'));
  const identity = await import(
    path.join(tree, 'src/lib/anki/uploadCardIdentity')
  );
  const apkg = await import(
    path.join(tree, 'src/services/ApkgPreviewService/extractApkg')
  );
  const collection = await import(
    path.join(tree, 'src/services/ApkgPreviewService/parseCollection')
  );
  const modules: BaselineModules = {
    DeckParser: parser.DeckParser,
    CardOption: options.default,
    Workspace: workspace.default,
    hashSourceKey: identity.hashSourceKey,
    uploadIdentityFingerprint: identity.uploadIdentityFingerprint,
  };
  return {
    modules,
    extractApkg: apkg.extractApkg,
    parseCollection: collection.parseCollection,
  };
}

async function record(tree: string, commit: string): Promise<Baseline> {
  const { modules, extractApkg, parseCollection } = await loadModules(tree);
  const names = walkFixtureNames(tree);
  const fixtures = fixtureFiles(tree, names);
  const baseline: Baseline = {
    recordedFrom: commit,
    fixtures: Object.fromEntries(
      fixtures.map((file) => [file.name, shortHash(file.contents)])
    ),
    table: tableTitles(),
    runs: {},
    anonymousApkgGuids: {},
  };
  for (const spec of runSpecs(fixtures)) {
    try {
      baseline.runs[spec.key] = await recordRun(modules, spec);
    } catch (error) {
      baseline.runs[spec.key] = { error: (error as Error).constructor.name };
    }
  }
  for (const file of SYNTHETIC_FILES) {
    const workspace = new modules.Workspace(true, 'fs');
    const name = path.basename(file.name);
    const parser = new modules.DeckParser({
      name,
      settings: new modules.CardOption({
        cherry: 'false',
        'enable-input': 'true',
      }),
      files: file.withImage
        ? [{ name, contents: file.contents }, TABLE_IMAGE]
        : [{ name, contents: file.contents }],
      noLimits: true,
      workspace,
    });
    const archive = await extractApkg(await parser.build(workspace));
    const notes = parseCollection(archive.collectionBuffer, null).notes;
    baseline.anonymousApkgGuids[file.name] = [...notes.values()]
      .map((note: { guid?: string }) => note.guid ?? '')
      .sort();
  }
  return baseline;
}

function writeBaseline(baseline: Baseline): void {
  const runLines = Object.entries(baseline.runs).map(
    ([key, run]) => `    ${JSON.stringify(key)}: ${JSON.stringify(run)}`
  );
  const apkgLines = Object.entries(baseline.anonymousApkgGuids).map(
    ([key, guids]) => `    ${JSON.stringify(key)}: ${JSON.stringify(guids)}`
  );
  const text = [
    '{',
    `  "recordedFrom": ${JSON.stringify(baseline.recordedFrom)},`,
    `  "fixtures": ${JSON.stringify(baseline.fixtures)},`,
    `  "table": ${JSON.stringify(baseline.table)},`,
    '  "runs": {',
    runLines.join(',\n'),
    '  },',
    '  "anonymousApkgGuids": {',
    apkgLines.join(',\n'),
    '  }',
    '}',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(repoRoot, BASELINE_PATH), text);
}

async function main(): Promise<void> {
  if (base == null || process.env.SKIP_CREATE_DECK) {
    process.stdout.write(USAGE);
    process.exit(base == null ? 2 : 1);
  }
  const commit = execFileSync('git', ['rev-parse', base], { cwd: repoRoot })
    .toString()
    .trim();
  const tree = path.join(repoRoot, '.upload-guid-baseline-base');
  const tarball = path.join(os.tmpdir(), `upload-guid-baseline-${commit}.tar`);
  fs.rmSync(tree, { recursive: true, force: true });
  fs.mkdirSync(tree);
  execFileSync(
    'git',
    ['archive', '--output', tarball, commit, 'src', 'create_deck'],
    { cwd: repoRoot }
  );
  execFileSync('tar', ['-x', '-f', tarball, '-C', tree]);
  process.env.WORKSPACE_BASE = path.join(os.tmpdir(), 'upload-guid-baseline');
  fs.mkdirSync(process.env.WORKSPACE_BASE, { recursive: true });
  silenceParserLogs();
  try {
    const baseline = await record(tree, commit);
    writeBaseline(baseline);
    process.stdout.write(
      `recorded ${Object.keys(baseline.runs).length} runs from ${commit}\n`
    );
  } finally {
    fs.rmSync(tree, { recursive: true, force: true });
    fs.rmSync(tarball, { force: true });
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    process.stderr.write(`${String(error)}\n`);
    process.exit(1);
  }
);
