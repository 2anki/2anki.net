import {
  buildConversionReport,
  MAX_REPORT_ENTRIES,
} from './buildConversionReport';

const baseInput = {
  blocksSeen: 52,
  cardsCreated: 34,
  emptyBackCount: 0,
  forbiddenBlockCount: 0,
};

describe('buildConversionReport', () => {
  it('produces an empty-entries report for a clean conversion', () => {
    const report = buildConversionReport(baseInput);

    expect(report).toEqual({
      summary: { blocks_seen: 52, cards_created: 34, blocks_skipped: 0 },
      entries: [],
    });
  });

  it('records skipped database rows as an output-stage entry that does not inflate blocks_skipped', () => {
    const report = buildConversionReport({ ...baseInput, rowPagesSkipped: 5 });

    expect(report.summary.blocks_skipped).toBe(0);
    expect(report.entries).toEqual([
      expect.objectContaining({
        stage: 'output',
        reason_code: 'row_pages_skipped',
        count: 5,
      }),
    ]);
  });

  it('omits the row-pages-skipped entry when none were skipped', () => {
    const report = buildConversionReport({ ...baseInput, rowPagesSkipped: 0 });

    expect(
      report.entries.some((e) => e.reason_code === 'row_pages_skipped')
    ).toBe(false);
  });

  it('aggregates every signal into one accounting', () => {
    const report = buildConversionReport({
      ...baseInput,
      emptyBackCount: 2,
      droppedImageAssetCount: 1,
      forbiddenBlockCount: 3,
      truncation: { blocksConverted: 40, subDeckRulesSkipped: false },
      unsupportedBlockTypeCounts: new Map([
        ['embed', 4],
        ['synced_block', 1],
      ]),
    });

    expect(report.summary.blocks_skipped).toBe(11);
    expect(report.entries).toEqual([
      expect.objectContaining({
        stage: 'block',
        reason_code: 'blocks_forbidden',
        count: 3,
      }),
      expect.objectContaining({
        stage: 'card',
        reason_code: 'empty_back',
        count: 2,
      }),
      expect.objectContaining({
        stage: 'media',
        reason_code: 'assets_dropped:image',
        count: 1,
      }),
      expect.objectContaining({
        stage: 'output',
        reason_code: 'truncated',
        count: 1,
      }),
      expect.objectContaining({
        reason_code: 'unsupported_block:embed',
        count: 4,
      }),
      expect.objectContaining({
        reason_code: 'unsupported_block:synced_block',
        count: 1,
      }),
    ]);
    expect(report.truncated).toBeUndefined();
  });

  it('names each dropped asset kind in its own entry', () => {
    const report = buildConversionReport({
      ...baseInput,
      droppedImageAssetCount: 2,
      droppedAudioAssetCount: 1,
      droppedFileAssetCount: 3,
    });

    expect(report.entries).toEqual([
      expect.objectContaining({
        stage: 'media',
        reason_code: 'assets_dropped:image',
        count: 2,
      }),
      expect.objectContaining({
        stage: 'media',
        reason_code: 'assets_dropped:audio',
        count: 1,
      }),
      expect.objectContaining({
        stage: 'media',
        reason_code: 'assets_dropped:file',
        count: 3,
      }),
    ]);
    expect(report.summary.blocks_skipped).toBe(6);
  });

  it('reports media over a download limit in its own entry, apart from media that could not be downloaded', () => {
    const report = buildConversionReport({
      ...baseInput,
      droppedAudioAssetCount: 1,
      oversizedAssetCount: 2,
    });

    expect(report.entries).toEqual([
      expect.objectContaining({
        stage: 'media',
        reason_code: 'assets_dropped:audio',
        count: 1,
      }),
      expect.objectContaining({
        stage: 'media',
        reason_code: 'assets_too_large',
        count: 2,
      }),
    ]);
    expect(report.summary.blocks_skipped).toBe(3);
  });

  it('omits an asset kind with no drops', () => {
    const report = buildConversionReport({
      ...baseInput,
      droppedImageAssetCount: 0,
      droppedAudioAssetCount: 2,
      droppedFileAssetCount: 0,
    });

    expect(report.entries).toEqual([
      expect.objectContaining({
        stage: 'media',
        reason_code: 'assets_dropped:audio',
        count: 2,
      }),
    ]);
  });

  it('drops zero-count signals instead of writing noise entries', () => {
    const report = buildConversionReport({
      ...baseInput,
      emptyBackCount: 1,
    });

    expect(report.entries).toHaveLength(1);
    expect(report.entries[0].reason_code).toBe('empty_back');
  });

  it('flags a package over the AnkiWeb sync size limit', () => {
    const report = buildConversionReport({
      ...baseInput,
      apkgSizeMegabytes: 142.7,
    });

    expect(report.entries).toEqual([
      expect.objectContaining({
        stage: 'output',
        reason_code: 'oversized_package',
        count: 1,
      }),
    ]);
  });

  it('flags notes Anki will drop for a duplicate guid', () => {
    const report = buildConversionReport({
      ...baseInput,
      duplicateGuidCount: 3,
    });

    expect(report.entries).toEqual([
      expect.objectContaining({
        stage: 'card',
        reason_code: 'duplicate_guid',
        count: 3,
      }),
    ]);
  });

  it('does not flag a package at or under the size limit', () => {
    const atLimit = buildConversionReport({
      ...baseInput,
      apkgSizeMegabytes: 100,
    });
    const underLimit = buildConversionReport({
      ...baseInput,
      apkgSizeMegabytes: 5,
    });

    expect(atLimit.entries).toEqual([]);
    expect(underLimit.entries).toEqual([]);
  });

  it('does not flag a package with no duplicate guids', () => {
    const report = buildConversionReport({
      ...baseInput,
      duplicateGuidCount: 0,
    });

    expect(report.entries).toEqual([]);
  });

  it('excludes the oversized-package entry from blocks_skipped', () => {
    const report = buildConversionReport({
      ...baseInput,
      emptyBackCount: 2,
      apkgSizeMegabytes: 150,
    });

    expect(report.summary.blocks_skipped).toBe(2);
  });

  it('counts the duplicate-guid entry toward blocks_skipped', () => {
    const report = buildConversionReport({
      ...baseInput,
      duplicateGuidCount: 2,
    });

    expect(report.summary.blocks_skipped).toBe(2);
  });

  it('caps distinct entries and tallies the overflow', () => {
    const types = new Map<string, number>();
    for (let i = 0; i < MAX_REPORT_ENTRIES + 10; i++) {
      types.set(`custom_${i}`, 2);
    }
    const report = buildConversionReport({
      ...baseInput,
      unsupportedBlockTypeCounts: types,
    });

    expect(report.entries).toHaveLength(MAX_REPORT_ENTRIES);
    expect(report.truncated).toBe(true);
    expect(report.omitted_entry_count).toBe(20);
    expect(report.summary.blocks_skipped).toBe((MAX_REPORT_ENTRIES + 10) * 2);
  });

  it('counts the toggles Cherry-pick left out', () => {
    const report = buildConversionReport({
      ...baseInput,
      cherrySkippedCount: 7,
    });

    expect(report.entries).toEqual([
      expect.objectContaining({
        stage: 'card',
        reason_code: 'cherry_skipped',
        count: 7,
      }),
    ]);
  });

  it('counts the answers Notion did not send apart from empty backs', () => {
    const report = buildConversionReport({
      ...baseInput,
      backFetchFailedCount: 3,
    });

    expect(report.entries).toEqual([
      expect.objectContaining({
        stage: 'card',
        reason_code: 'back_fetch_failed',
        count: 3,
      }),
    ]);
  });

  it('adds no cherry entry when nothing was left out', () => {
    const report = buildConversionReport({ ...baseInput });

    expect(report.entries.some((e) => e.reason_code === 'cherry_skipped')).toBe(
      false
    );
  });
});
