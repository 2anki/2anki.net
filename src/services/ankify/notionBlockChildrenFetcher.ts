import { Client as NotionClient } from '@notionhq/client';
import { withRetry } from '../NotionService/helpers/withRetry';
import { makeWithRetryNotionClientLogger } from '../NotionService/helpers/notionClientLogger';
import { notionTokenCooldowns } from '../NotionService/helpers/notionTokenCooldown';

export const notionBlockChildrenFetcherFactory = (token: string) => {
  const notion = new NotionClient({
    auth: token,
    logger: makeWithRetryNotionClientLogger(),
    retry: false,
  });
  const cooldown = notionTokenCooldowns.forToken(token);
  return async (blockId: string) => {
    const aggregated: unknown[] = [];
    let cursor: string | undefined;
    do {
      const startCursor = cursor;
      const response = await withRetry(
        () =>
          notion.blocks.children.list({
            block_id: blockId,
            page_size: 100,
            ...(startCursor == null ? {} : { start_cursor: startCursor }),
          }),
        { label: 'ankify:blocks.children.list', cooldown }
      );
      aggregated.push(...response.results);
      cursor = response.next_cursor ?? undefined;
    } while (cursor != null);
    return aggregated as never;
  };
};
