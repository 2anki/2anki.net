import { vi, type Mock } from 'vitest';
import { buildNotionPageMetaFetcher } from './buildNotionPageMetaFetcher';

const DATABASE_NOT_PAGE_ERROR = Object.assign(
  new Error('aaaa is a database, not a page. Retrieve the database instead.'),
  { code: 'validation_error' }
);

const makeNotionClient = (overrides: {
  pagesRetrieve?: Mock;
  databasesRetrieve?: Mock;
}) => ({
  pages: { retrieve: overrides.pagesRetrieve ?? vi.fn() },
  databases: { retrieve: overrides.databasesRetrieve ?? vi.fn() },
});

describe('buildNotionPageMetaFetcher', () => {
  test('reads title, url, and icon from a page', async () => {
    const client = makeNotionClient({
      pagesRetrieve: vi.fn().mockResolvedValue({
        url: 'https://www.notion.so/page-1',
        icon: { type: 'emoji', emoji: '📘' },
        properties: {
          title: {
            type: 'title',
            title: [{ plain_text: 'Pharmacology notes' }],
          },
        },
      }),
    });

    const meta = await buildNotionPageMetaFetcher(
      'token',
      () => client
    )('page-1');

    expect(meta).toEqual({
      title: 'Pharmacology notes',
      url: 'https://www.notion.so/page-1',
      icon: '📘',
      objectType: 'page',
      lastEditedTime: null,
    });
  });

  test('falls back to the database title when the id is a database, not a page', async () => {
    const databasesRetrieve = vi.fn().mockResolvedValue({
      url: 'https://www.notion.so/db-1',
      icon: { type: 'emoji', emoji: '🧪' },
      title: [{ plain_text: 'Pharmacology' }],
    });
    const client = makeNotionClient({
      pagesRetrieve: vi.fn().mockRejectedValue(DATABASE_NOT_PAGE_ERROR),
      databasesRetrieve,
    });

    const meta = await buildNotionPageMetaFetcher(
      'token',
      () => client
    )('db-1');

    expect(databasesRetrieve).toHaveBeenCalledWith({ database_id: 'db-1' });
    expect(meta).toEqual({
      title: 'Pharmacology',
      url: 'https://www.notion.so/db-1',
      icon: '🧪',
      objectType: 'database',
      lastEditedTime: null,
    });
  });

  test('skips the page lookup entirely when the object type is already known to be a database', async () => {
    const pagesRetrieve = vi.fn();
    const databasesRetrieve = vi.fn().mockResolvedValue({
      url: 'https://www.notion.so/db-1',
      icon: { type: 'emoji', emoji: '🧪' },
      title: [{ plain_text: 'Pharmacology' }],
    });
    const client = makeNotionClient({ pagesRetrieve, databasesRetrieve });

    const meta = await buildNotionPageMetaFetcher('token', () => client)(
      'db-1',
      'database'
    );

    expect(pagesRetrieve).not.toHaveBeenCalled();
    expect(databasesRetrieve).toHaveBeenCalledWith({ database_id: 'db-1' });
    expect(meta).toEqual({
      title: 'Pharmacology',
      url: 'https://www.notion.so/db-1',
      icon: '🧪',
      objectType: 'database',
      lastEditedTime: null,
    });
  });

  test('rethrows errors that are not the database-not-page validation error', async () => {
    const client = makeNotionClient({
      pagesRetrieve: vi.fn().mockRejectedValue(new Error('boom')),
    });

    await expect(
      buildNotionPageMetaFetcher('token', () => client)('page-1')
    ).rejects.toThrow('boom');
  });

  test('reads the page last edited time so an unchanged page can skip its walk', async () => {
    const client = makeNotionClient({
      pagesRetrieve: vi.fn().mockResolvedValue({
        last_edited_time: '2026-12-19T10:31:00.000Z',
        properties: {},
      }),
    });

    const meta = await buildNotionPageMetaFetcher(
      'token',
      () => client
    )('page-1');

    expect(meta.lastEditedTime).toEqual(new Date('2026-12-19T10:31:00.000Z'));
  });

  test.each([
    ['archived', { archived: true }],
    ['in the trash', { in_trash: true }],
  ])(
    'reports no last edited time for a page %s, so the sync walks it',
    async (_label, flags) => {
      const client = makeNotionClient({
        pagesRetrieve: vi.fn().mockResolvedValue({
          last_edited_time: '2026-12-19T10:31:00.000Z',
          properties: {},
          ...flags,
        }),
      });

      const meta = await buildNotionPageMetaFetcher(
        'token',
        () => client
      )('page-1');

      expect(meta.lastEditedTime).toBeNull();
    }
  );

  test('reports no last edited time for an unparseable value', async () => {
    const client = makeNotionClient({
      pagesRetrieve: vi.fn().mockResolvedValue({
        last_edited_time: 'not a date',
        properties: {},
      }),
    });

    const meta = await buildNotionPageMetaFetcher(
      'token',
      () => client
    )('page-1');

    expect(meta.lastEditedTime).toBeNull();
  });
});
