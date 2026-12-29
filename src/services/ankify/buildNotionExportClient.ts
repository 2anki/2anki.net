import { Client as NotionClient } from '@notionhq/client';

import { NotionExportClient } from '../../usecases/ankify/ExportReviewDataToNotionUseCase';

export const buildNotionExportClient = (token: string): NotionExportClient => {
  const notion = new NotionClient({ auth: token });
  const findFirstDataSourceId = async (
    databaseId: string
  ): Promise<string | null> => {
    const database = await notion.databases.retrieve({
      database_id: databaseId,
    });
    const dataSources =
      'data_sources' in database
        ? (database as { data_sources: { id: string }[] }).data_sources
        : [];
    return dataSources[0]?.id ?? null;
  };
  return {
    databases: {
      query: async (params) => {
        const dataSourceId = await findFirstDataSourceId(params.database_id);
        if (dataSourceId == null) {
          return { results: [], next_cursor: null };
        }
        const res = await notion.dataSources.query({
          data_source_id: dataSourceId,
          filter: params.filter,
          start_cursor: params.start_cursor,
        });
        return { results: res.results, next_cursor: res.next_cursor };
      },
    },
    pages: {
      create: async (params) => {
        const databaseId = params.parent.database_id;
        const dataSourceId = await findFirstDataSourceId(databaseId);
        if (dataSourceId == null) {
          throw new Error(
            'No data source found for the selected Notion database'
          );
        }
        return notion.pages.create({
          parent: {
            type: 'data_source_id',
            data_source_id: dataSourceId,
          },
          properties: params.properties as Parameters<
            typeof notion.pages.create
          >[0]['properties'],
        });
      },
    },
    getSchema: async (databaseId) => {
      const dataSourceId = await findFirstDataSourceId(databaseId);
      if (dataSourceId == null) {
        return { properties: {} };
      }
      const dataSource = await notion.dataSources.retrieve({
        data_source_id: dataSourceId,
      });
      const properties =
        (
          dataSource as {
            properties?: Record<string, { type: string; name?: string }>;
          }
        ).properties ?? {};
      return { properties };
    },
  };
};
