import knex from 'knex';

import { EmojiFeedbackRepository } from './EmojiFeedbackRepository';
import { LowRatingContextRepository } from './LowRatingContextRepository';

const pg = knex({ client: 'pg' });

describe('EmojiFeedbackRepository insert generated SQL', () => {
  it('maps the conversion fields to their columns', () => {
    const repo = new EmojiFeedbackRepository(pg);

    const sql = repo
      .buildInsertQuery({
        rating: 1,
        comment: null,
        page: 'downloads/deck_done',
        email: null,
        owner: 21770,
        jobId: 918,
        uploadId: null,
        inputFormat: 'notion',
      })
      .toString();

    expect(sql).toContain('insert into "emoji_feedback"');
    expect(sql).toContain('"owner"');
    expect(sql).toContain('"job_id"');
    expect(sql).toContain('"upload_id"');
    expect(sql).toContain('"input_format"');
    expect(sql).toContain('21770');
    expect(sql).toContain('918');
    expect(sql).toContain("'notion'");
  });

  it('writes null for the conversion fields when they are omitted', () => {
    const repo = new EmojiFeedbackRepository(pg);

    const sql = repo
      .buildInsertQuery({
        rating: 5,
        comment: null,
        page: 'downloads/deck_done',
        email: null,
      })
      .toString();

    expect(sql).toContain('insert into "emoji_feedback"');
    expect(sql).toMatch(/"input_format"/);
    expect(sql).toContain('NULL');
  });
});

describe('EmojiFeedbackRepository file format and outcome generated SQL', () => {
  it('writes the file format and outcome to their columns', () => {
    const repo = new EmojiFeedbackRepository(pg);

    const sql = repo
      .buildInsertQuery({
        rating: 1,
        comment: null,
        page: '/upload',
        email: null,
        fileFormat: 'pdf',
        outcome: 'failure',
      })
      .toString();

    expect(sql).toMatch(
      /insert into "emoji_feedback" \(.*"file_format".*"outcome".*\) values/
    );
    expect(sql).toContain("'pdf'");
    expect(sql).toContain("'failure'");
  });

  it('writes null to both columns when they are omitted', () => {
    const repo = new EmojiFeedbackRepository(pg);

    const sql = repo
      .buildInsertQuery({
        rating: 5,
        comment: null,
        page: '/upload',
        email: null,
      })
      .toString();

    expect(sql).toContain('"file_format"');
    expect(sql).toContain('"outcome"');
    expect(sql).not.toContain("'pdf'");
  });

  it('reads the file format and outcome with the recent comments', () => {
    const repo = new EmojiFeedbackRepository(pg);

    expect(repo.buildRecentCommentsQuery(20).toString()).toBe(
      'select "rating", "comment", "page", "file_format", "outcome", "created_at" ' +
        'from "emoji_feedback" where "comment" is not null and "comment" != \'\' ' +
        'order by "created_at" desc limit 20'
    );
  });
});

describe('EmojiFeedbackRepository dedupe-count generated SQL', () => {
  it('filters by email, low rating and a day range with bound params', () => {
    const repo = new EmojiFeedbackRepository(pg);

    const sql = repo
      .buildLowRatingsFromEmailOnDayQuery(
        'learner@example.com',
        new Date('2026-10-19T12:00:00.000Z')
      )
      .toString();

    expect(sql).toContain('select count(*) as "count" from "emoji_feedback"');
    expect(sql).toContain("LOWER(TRIM(email)) = LOWER('learner@example.com')");
    expect(sql).toContain('"rating" <= 2');
    expect(sql).toMatch(/"created_at" >= '[^']+' and "created_at" < '[^']+'/);
    expect(sql).toContain('limit 1');
  });
});

describe('LowRatingContextRepository generated SQL', () => {
  const repo = new LowRatingContextRepository(pg);

  it('looks up the account by user id', () => {
    expect(repo.buildUserQuery(21770).toString()).toBe(
      'select "id", "email", "email_verified", "patreon" from "users" where "id" = 21770 limit 1'
    );
  });

  it('matches an active subscription on either lowercased email column', () => {
    expect(
      repo.buildActiveSubscriptionQuery('Learner@Example.com').toString()
    ).toBe(
      'select * from "subscriptions" where "active" = true and ' +
        "(LOWER(linked_email) = LOWER('Learner@Example.com') " +
        "or LOWER(email) = LOWER('Learner@Example.com')) limit 1"
    );
  });

  it('reads the newest job for an owner', () => {
    expect(repo.buildLatestJobQuery('21770').toString()).toBe(
      'select "id", "status" from "jobs" where "owner" = \'21770\' ' +
        'order by "id" desc limit 1'
    );
  });

  it('reads the newest upload for an owner by id and never its filename', () => {
    expect(repo.buildLatestUploadQuery(4242).toString()).toBe(
      'select "id", "created_at" from "uploads" where "owner" = 4242 ' +
        'order by "id" desc limit 1'
    );
  });
});
