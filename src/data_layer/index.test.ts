import { getDatabase } from './index';

describe('getDatabase', () => {
  it('names a failed query with placeholders, never its bound values', () => {
    const config = getDatabase().client.config as {
      compileSqlOnError?: boolean;
    };

    expect(config.compileSqlOnError).toBe(false);
  });
});
