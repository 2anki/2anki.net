import { vi, type Mocked } from 'vitest';
import knex, { Knex } from 'knex';
import JobService from './JobService';
import JobRepository from '../data_layer/JobRepository';

async function makeDb(): Promise<Knex> {
  const db = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await db.schema.createTable('jobs', (t) => {
    t.increments('id');
    t.string('owner').notNullable();
    t.string('object_id').notNullable();
    t.string('title');
    t.string('type');
    t.string('status').notNullable();
    t.timestamp('created_at');
    t.timestamp('last_edited_time');
    t.string('job_reason_failure');
    t.integer('card_count');
    t.text('conversion_report');
    t.unique(['object_id', 'owner']);
  });
  await db.schema.createTable('uploads', (t) => {
    t.increments('id');
    t.integer('owner').notNullable();
    t.string('key').notNullable();
    t.string('object_id');
  });
  return db;
}

describe('JobService.deleteJobById', () => {
  let db: Knex;
  let service: JobService;

  beforeEach(async () => {
    db = await makeDb();
    service = new JobService(new JobRepository(db));
    await db('jobs').insert([
      { id: 42, owner: '1', object_id: 'page-a', status: 'done', title: 'A' },
      { id: 43, owner: '1', object_id: 'page-b', status: 'started' },
      {
        id: 44,
        owner: '1',
        object_id: 'page-c',
        status: 'step2_extracting',
      },
      { id: 50, owner: '2', object_id: 'page-a', status: 'done' },
    ]);
    await db('uploads').insert([
      { id: 1, owner: 1, key: 'a-1.apkg', object_id: 'page-a' },
      { id: 2, owner: 1, key: 'a-2.apkg', object_id: 'page-a' },
      { id: 3, owner: 2, key: 'other.apkg', object_id: 'page-a' },
    ]);
  });

  afterEach(async () => {
    await db.destroy();
  });

  const remainingIds = async () =>
    (await db('jobs').select('id').orderBy('id')).map((row) => row.id);

  it('deletes the job and returns it with its latest download key', async () => {
    const listed = (await service.getJobsByOwner('1')).find(
      (job) => job.id === 42
    );

    const result = await service.deleteJobById('42', '1');

    expect(result).toEqual(listed);
    expect(result).toMatchObject({
      id: 42,
      download_key: 'a-2.apkg',
      upload_id: 2,
    });
    expect(await remainingIds()).toEqual([43, 44, 50]);
  });

  it("returns null and keeps another owner's job", async () => {
    const result = await service.deleteJobById('50', '1');

    expect(result).toBeNull();
    expect(await remainingIds()).toEqual([42, 43, 44, 50]);
  });

  it.each([
    '999',
    '042',
    ' 42',
    '42.0',
    '4.2e1',
    '-42',
    'abc',
    '',
    '99999999999',
  ])('returns null and deletes nothing for id %j', async (id) => {
    const result = await service.deleteJobById(id, '1');

    expect(result).toBeNull();
    expect(await remainingIds()).toEqual([42, 43, 44, 50]);
  });

  it.each(['43', '44'])('refuses to delete in-progress job %s', async (id) => {
    await expect(service.deleteJobById(id, '1')).rejects.toThrow(
      'Cannot delete job while it is in progress'
    );
    expect(await remainingIds()).toEqual([42, 43, 44, 50]);
  });
});

describe('JobService.getConversionReport', () => {
  const storedReport = {
    summary: { blocks_seen: 52, cards_created: 34, blocks_skipped: 3 },
    entries: [
      {
        stage: 'card',
        reason_code: 'empty_back',
        human_reason: 'Cards whose back came out empty',
        count: 3,
      },
    ],
  };
  let repository: Mocked<JobRepository>;
  let service: JobService;

  beforeEach(() => {
    repository = {
      findConversionReportRow: vi.fn(),
    } as unknown as Mocked<JobRepository>;
    service = new JobService(repository);
  });

  it('reports a missing job', async () => {
    repository.findConversionReportRow.mockResolvedValue(undefined);

    const result = await service.getConversionReport('missing', '1');

    expect(result).toEqual({ jobExists: false, report: null });
    expect(repository.findConversionReportRow).toHaveBeenCalledWith(
      'missing',
      '1'
    );
  });

  it('maps the stored report to the typed shape', async () => {
    repository.findConversionReportRow.mockResolvedValue({
      conversion_report: storedReport,
    });

    const result = await service.getConversionReport('job-1', '1');

    expect(result).toEqual({ jobExists: true, report: storedReport });
  });

  it('returns a null report when the job has none stored', async () => {
    repository.findConversionReportRow.mockResolvedValue({
      conversion_report: null,
    });

    const result = await service.getConversionReport('job-1', '1');

    expect(result).toEqual({ jobExists: true, report: null });
  });

  it('returns a null report when the stored value is malformed', async () => {
    repository.findConversionReportRow.mockResolvedValue({
      conversion_report: '{not json',
    });

    const result = await service.getConversionReport('job-1', '1');

    expect(result).toEqual({ jobExists: true, report: null });
  });
});
