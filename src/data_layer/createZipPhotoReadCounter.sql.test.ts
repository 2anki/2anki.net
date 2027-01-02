import knex from 'knex';

import { buildZipPhotoReadCountQuery } from './createZipPhotoReadCounter';

const since = new Date('2027-01-01T00:00:00.000Z');

describe('zip photo read count generated SQL', () => {
  const pg = knex({ client: 'pg' });

  afterAll(async () => {
    await pg.destroy();
  });

  it('counts the uploader zip image quiz reads since the start of the month', () => {
    const { sql, bindings } = buildZipPhotoReadCountQuery(
      pg,
      { userId: 46, anonymousPassId: null },
      'zip_image_quiz',
      since
    ).toSQL();

    expect(sql).toBe(
      `select count(*) as "count" from "events" where "user_id" = ? and "name" = ? and "created_at" >= ? and props->>'surface' = ?`
    );
    expect(bindings).toEqual([
      46,
      'ai_usage_recorded',
      since,
      'zip_image_quiz',
    ]);
  });

  it('counts a pass holder by the pass when no account is signed in', () => {
    const { sql, bindings } = buildZipPhotoReadCountQuery(
      pg,
      { userId: null, anonymousPassId: 31 },
      'zip_image_quiz',
      since
    ).toSQL();

    expect(sql).toBe(
      `select count(*) as "count" from "events" where "anonymous_pass_id" = ? and "name" = ? and "created_at" >= ? and props->>'surface' = ?`
    );
    expect(bindings).toEqual([
      31,
      'ai_usage_recorded',
      since,
      'zip_image_quiz',
    ]);
  });
});
