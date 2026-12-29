import knex, { Knex } from 'knex';
import UploadRepository from './UploadRespository';

describe('UploadRepository.getLastReconvertibleUpload with a mind-map export', () => {
  it('picks the newest .apkg row whatever its source, so a saved mind-map deck becomes the Recent entry', async () => {
    const pg = knex({ client: 'pg' });
    let capturedSql = '';
    const mindmapRow = {
      key: '7-1735480000000-saved.apkg',
      filename: 'Cell biology.apkg',
      created_at: new Date('2026-12-29T12:00:00.000Z'),
    };
    const database = ((table: string) => {
      const qb = pg(table);
      qb.first = function first(this: Knex.QueryBuilder) {
        capturedSql = this.clone().first().toString();
        return Promise.resolve(mindmapRow);
      } as unknown as typeof qb.first;
      return qb;
    }) as unknown as Knex;

    const result = await new UploadRepository(
      database
    ).getLastReconvertibleUpload(7);

    expect(capturedSql).toBe(
      'select "key", "filename", "created_at" from "uploads" where "owner" = 7 and "filename" is not null and lower(key) like \'%.apkg\' order by "created_at" desc limit 1'
    );
    expect(result).toEqual(mindmapRow);
  });
});
