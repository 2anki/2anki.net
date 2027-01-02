import knex from 'knex';

import {
  buildZipPhotoReadCountQuery,
  buildZipPhotoReadLock,
  buildZipPhotoReadReservationInsert,
  buildZipPhotoReadTimeouts,
} from './createZipPhotoReadReservations';

const since = new Date('2027-01-01T00:00:00.000Z');
const ACCOUNT = { userId: 46, anonymousPassId: null, requestId: 'req-3' };
const PASS = { userId: null, anonymousPassId: 31 };

describe('zip photo read reservation generated SQL', () => {
  const pg = knex({ client: 'pg' });

  afterAll(async () => {
    await pg.destroy();
  });

  it('counts the uploader zip image quiz reservations since the start of the month', () => {
    const { sql, bindings } = buildZipPhotoReadCountQuery(
      pg,
      ACCOUNT,
      'zip_image_quiz',
      since
    ).toSQL();

    expect(sql).toBe(
      `select count(*) as "count" from "events" where "user_id" = ? and "name" = ? and "created_at" >= ? and props->>'surface' = ? and props->>'server_marker' = 'true'`
    );
    expect(bindings).toEqual([
      46,
      'zip_photo_read_reserved',
      since,
      'zip_image_quiz',
    ]);
  });

  it('counts a pass holder by the pass when no account is signed in', () => {
    const { sql, bindings } = buildZipPhotoReadCountQuery(
      pg,
      PASS,
      'zip_image_quiz',
      since
    ).toSQL();

    expect(sql).toBe(
      `select count(*) as "count" from "events" where "anonymous_pass_id" = ? and "name" = ? and "created_at" >= ? and props->>'surface' = ? and props->>'server_marker' = 'true'`
    );
    expect(bindings).toEqual([
      31,
      'zip_photo_read_reserved',
      since,
      'zip_image_quiz',
    ]);
  });

  it.each([
    ['an account', ACCOUNT, [21017, 46]],
    ['a pass', PASS, [21018, 31]],
  ])(
    'locks %s in its own namespace for the transaction',
    (_label, owner, bindings) => {
      const lock = buildZipPhotoReadLock(pg, owner).toSQL();

      expect(lock.sql).toBe('select pg_advisory_xact_lock(?, ?)');
      expect(lock.bindings).toEqual(bindings);
    }
  );

  it('gives up waiting for the lock after 2 s and any statement after 5 s', () => {
    expect(
      buildZipPhotoReadTimeouts(pg).map((timeout) => timeout.toSQL().sql)
    ).toEqual([
      "set local lock_timeout = '2s'",
      "set local statement_timeout = '5s'",
    ]);
  });

  it('records a reservation against the uploader and returns its id', () => {
    const { sql, bindings } = buildZipPhotoReadReservationInsert(
      pg,
      ACCOUNT,
      'zip_image_quiz'
    ).toSQL();

    expect(sql).toBe(
      'insert into "events" ("anonymous_pass_id", "name", "props", "user_id") values (?, ?, ?, ?) returning "id"'
    );
    expect(bindings).toEqual([
      null,
      'zip_photo_read_reserved',
      JSON.stringify({
        surface: 'zip_image_quiz',
        request_id: 'req-3',
        server_marker: true,
      }),
      46,
    ]);
  });
});
