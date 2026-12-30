import { describe, expect, it } from 'vitest';

import type JobResponse from '@server/types/JobResponse';
import type { JobsId } from '@server/data_layer/public/Jobs';
import type UserUpload from '../../../lib/interfaces/UserUpload';
import type { DeckRow } from './toDeckRows';
import { selectableDeck } from './selectableDeck';

const job = (overrides: Partial<JobResponse> = {}): JobResponse => ({
  id: 1 as JobsId,
  owner: 'user-1',
  object_id: 'obj-1',
  status: 'done',
  created_at: new Date('2026-05-10T10:00:00Z'),
  last_edited_time: new Date('2026-05-10T10:00:00Z'),
  title: 'Biology',
  type: 'page',
  job_reason_failure: null,
  card_count: null,
  restartable: false,
  download_key: 'biology.apkg',
  upload_id: 3,
  empty_back_count: 0,
  ...overrides,
});

const upload = (overrides: Partial<UserUpload> = {}): UserUpload => ({
  id: 'upload-1',
  size_mb: 1,
  owner: 1,
  key: 'chemistry.apkg',
  filename: 'Chemistry.apkg',
  object_id: 'obj-upload-1',
  created_at: '2026-05-10T09:00:00Z',
  source: null,
  dropped_image_count: null,
  image_drop_reason: null,
  empty_back_count: null,
  ...overrides,
});

const jobRow = (overrides: Partial<JobResponse> = {}): DeckRow => ({
  source: 'notion',
  kind: 'job',
  job: job(overrides),
  sortKey: new Date(0),
});

const fileRow = (
  overrides: Partial<UserUpload> = {},
  source: 'upload' | 'app' | 'mcp' = 'upload'
): DeckRow => ({
  source,
  kind: 'file',
  upload: upload(overrides),
  droppedImageCount: 0,
  imageDropReason: null,
  emptyBackCount: 0,
  skippedAiFiles: [],
  sortKey: new Date(0),
});

describe('selectableDeck', () => {
  it('selects a finished deck by its stored key and title', () => {
    expect(selectableDeck(jobRow())).toEqual({
      key: 'biology.apkg',
      name: 'Biology',
    });
  });

  it('names an untitled finished deck by its key', () => {
    expect(selectableDeck(jobRow({ title: null }))).toEqual({
      key: 'biology.apkg',
      name: 'biology.apkg',
    });
  });

  it('selects a stored .apkg file by its key and filename', () => {
    expect(selectableDeck(fileRow())).toEqual({
      key: 'chemistry.apkg',
      name: 'Chemistry.apkg',
    });
  });

  it('selects decks made through MCP and the app like any other', () => {
    expect(
      selectableDeck({
        source: 'mcp',
        kind: 'job',
        job: job({ type: 'mcp' }),
        sortKey: new Date(0),
      })
    ).toEqual({ key: 'biology.apkg', name: 'Biology' });
    expect(selectableDeck(fileRow({ source: 'mcp' }, 'mcp'))).toEqual({
      key: 'chemistry.apkg',
      name: 'Chemistry.apkg',
    });
    expect(selectableDeck(fileRow({ source: 'app' }, 'app'))).toEqual({
      key: 'chemistry.apkg',
      name: 'Chemistry.apkg',
    });
  });

  it.each([
    ['in progress', { status: 'step2_creating_flashcards' }],
    ['failed', { status: 'failed' }],
    ['cancelled', { status: 'cancelled' }],
    ['without a stored deck', { download_key: null }],
    ['an Anki to Notion import', { type: 'apkg_import' }],
    ['not an .apkg', { download_key: 'notes.zip' }],
  ])('leaves a job row %s unselectable', (_label, overrides) => {
    expect(selectableDeck(jobRow(overrides))).toBeNull();
  });

  it('leaves a stored file that is not an .apkg unselectable', () => {
    expect(selectableDeck(fileRow({ key: 'export.csv' }))).toBeNull();
  });

  it('leaves Dropbox and Drive rows unselectable', () => {
    expect(
      selectableDeck({
        source: 'dropbox',
        kind: 'dropbox',
        upload: { id: 1, bytes: 1, name: 'a.html', created_at: null },
        sortKey: new Date(0),
      })
    ).toBeNull();
    expect(
      selectableDeck({
        source: 'drive',
        kind: 'drive',
        upload: {
          id: 'g',
          iconUrl: '',
          mimeType: 'text/html',
          name: 'b.html',
          sizeBytes: '1',
          url: 'https://drive.google.com/file/d/b',
          last_converted_at: null,
        },
        sortKey: new Date(0),
      })
    ).toBeNull();
  });
});
