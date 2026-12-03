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

const paragraphWithChildren = {
  object: 'block',
  id: 'paragraph-1',
  type: 'paragraph',
  paragraph: { rich_text: [], color: 'default' },
  parent: { type: 'block_id', block_id: 'parent' },
  created_time: '',
  last_edited_time: '',
  created_by: { object: 'user', id: 'u' },
  last_edited_by: { object: 'user', id: 'u' },
  has_children: true,
  archived: false,
  in_trash: false,
} as unknown as BlockObjectResponse;

const response = {
  object: 'list',
  results: [paragraphWithChildren],
  next_cursor: null,
  has_more: false,
  type: 'block',
  block: {},
} as unknown as ListBlockChildrenResponse;

function handlerWhoseChildBackFails(error: Error): BlockHandler {
  const exporter = new CustomExporter('', new Workspace(true, 'fs').location);
  const handler = new BlockHandler(
    exporter,
    {} as NotionAPIWrapper,
    new CardOption({})
  );
  vi.spyOn(handler, 'getBackSide').mockRejectedValue(error);
  return handler;
}

describe('renderBackResilient when a child back side fails', () => {
  it('rethrows an error marked as lost page access', async () => {
    const lost = new Error('page gone');
    markPageAccessLost(lost);
    const handler = handlerWhoseChildBackFails(lost);

    await expect(
      renderBackResilient(handler, [paragraphWithChildren], response, false)
    ).rejects.toBe(lost);
  });

  it('writes the placeholder for any other error', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const handler = handlerWhoseChildBackFails(new Error('socket hang up'));

    const back = await renderBackResilient(
      handler,
      [paragraphWithChildren],
      response,
      false
    );

    expect(back).toBe(MISSING_MEDIA_PLACEHOLDER);
  });
});
