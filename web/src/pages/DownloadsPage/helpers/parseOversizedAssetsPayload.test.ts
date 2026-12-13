import { describe, expect, it } from 'vitest';
import { parseOversizedAssetsPayload } from './parseOversizedAssetsPayload';
import type JobResponse from '@server/types/JobResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';

function buildJob(overrides: Partial<JobResponse> = {}): JobResponse {
  return {
    id: 1 as JobsId,
    owner: 'owner-1',
    object_id: 'page-id',
    status: 'done',
    created_at: new Date('2026-06-01T11:30:00Z'),
    last_edited_time: new Date('2026-06-01T11:30:00Z'),
    title: 'Page with a lecture recording',
    type: 'page',
    job_reason_failure: JSON.stringify({
      code: 'notion_assets_dropped',
      dropped_assets: 3,
      oversized_assets: 2,
    }),
    card_count: null,
    restartable: false,
    download_key: 'deck.apkg',
    upload_id: null,
    empty_back_count: 0,
    ...overrides,
  };
}

describe('parseOversizedAssetsPayload', () => {
  it('reads how many dropped assets were too large', () => {
    expect(parseOversizedAssetsPayload(buildJob())).toBe(2);
  });

  it('reads zero from a payload written before the count existed', () => {
    const job = buildJob({
      job_reason_failure: JSON.stringify({
        code: 'notion_assets_dropped',
        dropped_assets: 3,
      }),
    });
    expect(parseOversizedAssetsPayload(job)).toBe(0);
  });

  it('never reads more than the dropped assets', () => {
    const job = buildJob({
      job_reason_failure: JSON.stringify({
        code: 'notion_assets_dropped',
        dropped_assets: 1,
        oversized_assets: 4,
      }),
    });
    expect(parseOversizedAssetsPayload(job)).toBe(1);
  });

  it.each([
    ['a failed job', { status: 'failed' }],
    ['an upload job', { type: 'upload' }],
    ['a job with no payload', { job_reason_failure: null }],
    ['a payload that is not JSON', { job_reason_failure: 'not json' }],
    [
      'a count that is not a whole number',
      {
        job_reason_failure: JSON.stringify({
          dropped_assets: 3,
          oversized_assets: 'two',
        }),
      },
    ],
  ])('reads zero from %s', (_case, overrides) => {
    expect(
      parseOversizedAssetsPayload(buildJob(overrides as Partial<JobResponse>))
    ).toBe(0);
  });
});
