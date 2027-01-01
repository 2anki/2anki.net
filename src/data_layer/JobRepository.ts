import { Knex } from 'knex';
import Jobs from './public/Jobs';

export interface JobWithDownloadKey extends Jobs {
  download_key: string | null;
  upload_id: number | null;
}

export interface JobCompletion {
  cardCount: number;
  description?: string;
  conversionReport?: unknown;
}

class JobRepository {
  tableName = 'jobs';

  constructor(private readonly database: Knex) {}

  getJobsByOwner(owner: string): Promise<JobWithDownloadKey[]> {
    return this.jobsByOwnerQuery(owner);
  }

  jobsByOwnerQuery(owner: string) {
    return this.jobsWithDownloadKey(owner)
      .orderByRaw('?? is null', ['jobs.created_at'])
      .orderBy('jobs.created_at', 'desc')
      .orderBy('jobs.id', 'desc');
  }

  findJobWithDownloadKey(
    id: number,
    owner: string
  ): Promise<JobWithDownloadKey | undefined> {
    return this.jobsWithDownloadKey(owner).where({ 'jobs.id': id }).first();
  }

  private jobsWithDownloadKey(owner: string) {
    const latestUpload = this.database('uploads')
      .select('object_id')
      .max({ max_id: 'id' })
      .where({ owner })
      .whereNotNull('object_id')
      .groupBy('object_id')
      .as('latest_upload');

    return this.database(this.tableName)
      .leftJoin(latestUpload, 'latest_upload.object_id', 'jobs.object_id')
      .leftJoin('uploads', 'uploads.id', 'latest_upload.max_id')
      .where({ 'jobs.owner': owner })
      .select(
        'jobs.*',
        'uploads.key as download_key',
        'uploads.id as upload_id'
      );
  }

  deleteJob(id: string, owner: string) {
    return this.database(this.tableName).delete().where({
      id: id,
      owner: owner,
    });
  }

  deleteRunningJob(objectId: string, owner: string) {
    return this.database(this.tableName)
      .where({ object_id: objectId, owner: owner })
      .delete();
  }

  deleteJobByObjectId(objectId: string, owner: string): Promise<number> {
    return this.database(this.tableName)
      .where({ object_id: objectId, owner: owner })
      .whereIn('status', JobRepository.TERMINAL_STATUSES)
      .delete();
  }

  async create(
    id: string,
    owner: string,
    title?: string | null,
    type?: string
  ): Promise<Jobs | undefined> {
    const now = new Date();
    const rows = await this.database(this.tableName)
      .insert({
        type,
        title,
        object_id: id,
        owner,
        status: 'started',
        last_edited_time: now,
        started_at: now,
      })
      .onConflict(['object_id', 'owner'])
      .ignore()
      .returning('*');
    return rows[0] as Jobs | undefined;
  }

  findJobById(id: string, owner: string) {
    return this.database(this.tableName)
      .where({ object_id: id, owner })
      .returning('*')
      .first();
  }

  async existsByIdAndOwner(id: number, owner: string): Promise<boolean> {
    const row = await this.database(this.tableName)
      .where({ id, owner })
      .select('id')
      .first();
    return row != null;
  }

  findConversionReportRow(
    objectId: string,
    owner: string
  ): Promise<Pick<Jobs, 'conversion_report'> | undefined> {
    return this.database<Jobs>(this.tableName)
      .where({ object_id: objectId, owner })
      .select('conversion_report')
      .first();
  }

  findJobByObjectId(
    objectId: string
  ): Promise<Pick<Jobs, 'title' | 'created_at'> | undefined> {
    return this.database<Jobs>(this.tableName)
      .where({ object_id: objectId })
      .select('title', 'created_at')
      .first();
  }

  private inFlightLastEditedBefore(editedBefore: Date) {
    return this.database(this.tableName)
      .whereNotIn('status', ['done', 'failed', 'cancelled', 'interrupted'])
      .where((qb) =>
        qb
          .where('last_edited_time', '<', editedBefore)
          .orWhereNull('last_edited_time')
      );
  }

  markInterruptedClaudeJobs(editedBefore: Date): Promise<number> {
    return this.inFlightLastEditedBefore(editedBefore)
      .whereIn('type', ['claude', 'upload'])
      .update({ status: 'interrupted', last_edited_time: new Date() });
  }

  markInterruptedNotionJobs(editedBefore: Date): Promise<number> {
    return this.inFlightLastEditedBefore(editedBefore)
      .whereIn('type', ['page', 'database', 'conversion'])
      .update({ status: 'interrupted', last_edited_time: new Date() });
  }

  // Sweep for job types with no interrupted-marking of their own.
  // Claude and Notion types are excluded: their markInterrupted* methods above
  // own those rows, and this sweep used to run first and convert every
  // in-flight Notion job to 'failed' with no reason, making
  // markInterruptedNotionJobs dead code (#4176).
  failStrandedLegacyJobs(editedBefore: Date): Promise<number> {
    return this.inFlightLastEditedBefore(editedBefore)
      .where((qb) =>
        qb
          .whereNull('type')
          .orWhereNotIn('type', [
            'claude',
            'upload',
            'page',
            'database',
            'conversion',
          ])
      )
      .update({ status: 'failed' });
  }

  static readonly NOTION_JOB_TYPES = ['page', 'database', 'conversion'];

  resumableNotionJobClaimQuery(
    resumableReason: string,
    interruptedSince: Date,
    now: Date
  ) {
    const oldestResumable = this.database(this.tableName)
      .select('id')
      .where({ status: 'interrupted', job_reason_failure: resumableReason })
      .whereIn('type', JobRepository.NOTION_JOB_TYPES)
      .where('last_edited_time', '>=', interruptedSince)
      .orderBy('last_edited_time', 'asc')
      .limit(1);
    return this.database(this.tableName)
      .where('id', oldestResumable)
      .where({ status: 'interrupted', job_reason_failure: resumableReason })
      .update({
        status: 'started',
        job_reason_failure: '',
        last_edited_time: now,
        started_at: now,
      })
      .returning('*');
  }

  async claimResumableNotionJob(
    resumableReason: string,
    interruptedSince: Date,
    now: Date
  ): Promise<Jobs | undefined> {
    const rows = await this.resumableNotionJobClaimQuery(
      resumableReason,
      interruptedSince,
      now
    );
    return rows[0] as Jobs | undefined;
  }

  expireResumableNotionJobs(
    resumableReason: string,
    terminalReason: string,
    editedBefore: Date
  ): Promise<number> {
    return this.database(this.tableName)
      .where({ status: 'interrupted', job_reason_failure: resumableReason })
      .whereIn('type', JobRepository.NOTION_JOB_TYPES)
      .where('last_edited_time', '<', editedBefore)
      .update({ job_reason_failure: terminalReason });
  }

  static readonly TERMINAL_STATUSES = [
    'done',
    'failed',
    'cancelled',
    'interrupted',
  ];

  static readonly RESTARTABLE_TERMINAL_STATUSES = [
    'done',
    'failed',
    'interrupted',
  ];

  async restartJob(id: string, owner: string): Promise<Jobs | undefined> {
    const now = new Date();
    const rows = await this.database(this.tableName)
      .where({ object_id: id, owner })
      .whereIn('status', JobRepository.TERMINAL_STATUSES)
      .update({
        status: 'started',
        job_reason_failure: '',
        last_edited_time: now,
        started_at: now,
      })
      .returning('*');
    return rows[0] as Jobs | undefined;
  }

  async claimStaleOrTerminalJob(
    id: string,
    owner: string,
    stalenessMs: number
  ): Promise<Jobs | undefined> {
    const now = new Date();
    const staleCutoff = new Date(now.getTime() - stalenessMs);
    const rows = await this.database(this.tableName)
      .where({ object_id: id, owner })
      .where((claimable) => {
        claimable
          .whereIn('status', JobRepository.RESTARTABLE_TERMINAL_STATUSES)
          .orWhere((staleInFlight) => {
            staleInFlight
              .whereNotIn('status', JobRepository.TERMINAL_STATUSES)
              .andWhere('last_edited_time', '<', staleCutoff);
          });
      })
      .update({
        status: 'started',
        job_reason_failure: '',
        last_edited_time: now,
        started_at: now,
      })
      .returning('*');
    return rows[0] as Jobs | undefined;
  }

  async updateJobStatus(
    id: string,
    owner: string,
    status: string,
    description?: string,
    cardCount?: number,
    conversionReport?: unknown
  ): Promise<Jobs | undefined> {
    const isTerminal = JobRepository.TERMINAL_STATUSES.includes(status);
    const query = this.database(this.tableName).where({ object_id: id, owner });
    if (!isTerminal) {
      query.whereNotIn('status', JobRepository.TERMINAL_STATUSES);
    }
    // A finished deck must never present as failed: a racing writer (pool
    // shutdown, duplicate dispatch) marking failure after the success writer
    // marked done is the bug, not a state to record. done may still overwrite
    // failed — that is the restart path succeeding.
    if (isTerminal && status !== 'done') {
      query.whereNot('status', 'done');
    }
    const rows = await query
      .update(
        JobRepository.statusUpdate(
          status,
          description,
          cardCount,
          conversionReport
        )
      )
      .returning('*');
    return rows[0] as Jobs | undefined;
  }

  // A compare-and-set: a job already done, or cancelled while it converted,
  // matches no row, so the caller learns from undefined that this run did not
  // finish the job and must not count, announce or email it.
  async markDoneIfOpen(
    id: string,
    owner: string,
    completion: JobCompletion
  ): Promise<Jobs | undefined> {
    const rows = await this.database(this.tableName)
      .where({ object_id: id, owner })
      .whereNotIn('status', ['done', 'cancelled'])
      .update(
        JobRepository.statusUpdate(
          'done',
          completion.description,
          completion.cardCount,
          completion.conversionReport
        )
      )
      .returning('*');
    return rows[0] as Jobs | undefined;
  }

  private static statusUpdate(
    status: string,
    description?: string,
    cardCount?: number,
    conversionReport?: unknown
  ): Record<string, unknown> {
    const update: Record<string, unknown> = {
      status,
      job_reason_failure: description,
      last_edited_time: new Date(),
    };
    if (cardCount != null && cardCount >= 0) {
      update.card_count = cardCount;
    }
    // Written only when the caller has one: the done write, or an empty Notion
    // deck's failed write carrying its rescue offer. Every other failed write
    // leaves the key out, so it never nulls out a stored report.
    if (conversionReport != null) {
      update.conversion_report = JSON.stringify(conversionReport);
    }
    return update;
  }

  countJobsByType(owner: string, type: string): Promise<number> {
    return this.database(this.tableName)
      .where({ owner, type })
      .count('* as count')
      .first()
      .then((row) => Number((row as { count: string | number })?.count ?? 0));
  }

  countActiveJobsByOwner(owner: string): Promise<number> {
    return this.database(this.tableName)
      .where({ owner })
      .whereNotIn('status', JobRepository.TERMINAL_STATUSES)
      .count('* as count')
      .first()
      .then((row) => Number((row as { count: string | number })?.count ?? 0));
  }

  countOtherActiveJobsByOwner(
    owner: string,
    objectId: string
  ): Promise<number> {
    return this.database(this.tableName)
      .where({ owner })
      .whereNot('object_id', objectId)
      .whereNotIn('status', JobRepository.TERMINAL_STATUSES)
      .count('* as count')
      .first()
      .then((row) => Number((row as { count: string | number })?.count ?? 0));
  }

  countJobsByOwner(owner: string): Promise<number> {
    return this.database(this.tableName)
      .where({ owner })
      .count('* as count')
      .first()
      .then((row) => Number((row as { count: string | number })?.count ?? 0));
  }

  deleteOldJobs(type: string, olderThanMs: number): Promise<number> {
    const cutoff = new Date(Date.now() - olderThanMs);
    return this.database(this.tableName)
      .where({ type })
      .whereIn('status', JobRepository.TERMINAL_STATUSES)
      .where('last_edited_time', '<', cutoff)
      .delete();
  }
}

export default JobRepository;
