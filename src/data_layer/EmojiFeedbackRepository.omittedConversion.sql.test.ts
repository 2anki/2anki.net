import knex from 'knex';

import { EmojiFeedbackRepository } from './EmojiFeedbackRepository';

const pg = knex({ client: 'pg' });

function insertedValues(
  query: ReturnType<EmojiFeedbackRepository['buildInsertQuery']>
): Record<string, unknown> {
  const { sql, bindings } = query.toSQL();
  const columnList = /\(([^)]*)\) values/.exec(sql)?.[1] ?? '';
  const columns = columnList
    .split(',')
    .map((c) => c.trim().replaceAll('"', ''));
  return Object.fromEntries(columns.map((column, i) => [column, bindings[i]]));
}

describe('EmojiFeedbackRepository insert with no file format or outcome', () => {
  it('binds null to both columns', () => {
    const repo = new EmojiFeedbackRepository(pg);

    const values = insertedValues(
      repo.buildInsertQuery({
        rating: 5,
        comment: null,
        page: '/upload',
        email: null,
      })
    );

    expect(values).toMatchObject({ file_format: null, outcome: null });
  });

  it('binds the given values to their own columns', () => {
    const repo = new EmojiFeedbackRepository(pg);

    const values = insertedValues(
      repo.buildInsertQuery({
        rating: 5,
        comment: null,
        page: '/upload',
        email: null,
        fileFormat: 'pdf',
        outcome: 'success',
      })
    );

    expect(values).toMatchObject({ file_format: 'pdf', outcome: 'success' });
  });
});
