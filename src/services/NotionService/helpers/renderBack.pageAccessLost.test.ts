import { vi } from 'vitest';
import {
  BlockObjectResponse,
  ListBlockChildrenResponse,
} from '@notionhq/client/build/src/api-endpoints';
import CustomExporter from '../../../lib/parser/exporters/CustomExporter';
import CardOption from '../../../lib/parser/Settings/CardOption';
import Workspace from '../../../lib/parser/WorkSpace';
import { setupTests } from '../../../test/configure-jest';
import BlockHandler from '../BlockHandler/BlockHandler';
import NotionAPIWrapper from '../NotionAPIWrapper';
import { MISSING_MEDIA_PLACEHOLDER, renderBackResilient } from './renderBack';
import { markPageAccessLost } from './pageAccessLost';

beforeEach(() => setupTests());
afterEach(() => vi.restoreAllMocks());

const childPage = {
  object: 'block',
  id: 'child-page-1',
  type: 'child_page',
  child_page: { title: 'Sub page' },
  parent: { type: 'block_id', block_id: 'parent' },
  created_time: '',
  last_edited_time: '',
  created_by: { object: 'user', id: 'u' },
  last_edited_by: { object: 'user', id: 'u' },
  has_children: false,
  archived: false,
  in_trash: false,
} as unknown as BlockObjectResponse;

const response = {
  object: 'list',
  results: [childPage],
  next_cursor: null,
  has_more: false,
  type: 'block',
  block: {},
} as unknown as ListBlockChildrenResponse;

function handlerWhoseNotionReadFails(error: Error): {
  handler: BlockHandler;
  getPage: ReturnType<typeof vi.fn>;
} {
  const getPage = vi.fn().mockRejectedValue(error);
  const exporter = new CustomExporter('', new Workspace(true, 'fs').location);
  const handler = new BlockHandler(
    exporter,
    { getPage } as unknown as NotionAPIWrapper,
    new CardOption({})
  );
  return { handler, getPage };
}

describe('renderBackResilient when a child block fails to render', () => {
  it('rethrows an error marked as lost page access', async () => {
    const lost = new Error('page gone');
    markPageAccessLost(lost);
    const { handler, getPage } = handlerWhoseNotionReadFails(lost);

    await expect(
      renderBackResilient(handler, [childPage], response, false)
    ).rejects.toBe(lost);
    expect(getPage).toHaveBeenCalledWith('child-page-1');
  });

  it('writes the placeholder for any other error', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { handler, getPage } = handlerWhoseNotionReadFails(
      new Error('socket hang up')
    );

    const back = await renderBackResilient(
      handler,
      [childPage],
      response,
      false
    );

    expect(back).toBe(MISSING_MEDIA_PLACEHOLDER);
    expect(getPage).toHaveBeenCalledWith('child-page-1');
  });
});
