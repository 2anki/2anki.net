import { buildNotionExportClient } from './buildNotionExportClient';

interface SentRequest {
  path: string;
  body: unknown;
}

describe('buildNotionExportClient', () => {
  let sent: SentRequest[];
  let dataSources: Array<{ id: string }>;

  beforeEach(() => {
    sent = [];
    dataSources = [{ id: 'source-1' }];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL, init?: { body?: string }) => {
        const { pathname } = new URL(url);
        sent.push({
          path: pathname,
          body: init?.body == null ? null : JSON.parse(init.body),
        });
        const response = pathname.endsWith('/query')
          ? { results: [{ id: 'page-1' }], next_cursor: 'cursor-2' }
          : { data_sources: dataSources };
        return new Response(JSON.stringify(response), { status: 200 });
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks for the page after the cursor and hands back the next cursor', async () => {
    const filter = {
      property: 'Date',
      date: { on_or_after: '2030-03-01' },
    };

    const page = await buildNotionExportClient('tok').databases.query({
      database_id: 'tracker',
      filter,
      start_cursor: 'cursor-1',
    });

    expect(page).toEqual({
      results: [{ id: 'page-1' }],
      next_cursor: 'cursor-2',
    });
    expect(sent).toEqual([
      { path: '/v1/databases/tracker', body: null },
      {
        path: '/v1/data_sources/source-1/query',
        body: { filter, start_cursor: 'cursor-1' },
      },
    ]);
  });

  it('sends only the filter when a manual export checks one day', async () => {
    const filter = { property: 'Date', date: { equals: '2030-03-05' } };

    await buildNotionExportClient('tok').databases.query({
      database_id: 'tracker',
      filter,
    });

    expect(sent[1].body).toEqual({ filter });
  });

  it('finds no pages in a database without a data source', async () => {
    dataSources = [];

    const page = await buildNotionExportClient('tok').databases.query({
      database_id: 'tracker',
      filter: { property: 'Date', date: { equals: '2030-03-05' } },
    });

    expect(page).toEqual({ results: [], next_cursor: null });
  });
});
