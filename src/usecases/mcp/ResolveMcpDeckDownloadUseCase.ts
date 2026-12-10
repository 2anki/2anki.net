import { IUploadRepository } from '../../data_layer/UploadRespository';
import { HttpCodedError } from '../../lib/errors/HttpCodedError';

export const MCP_DECK_PRESIGN_TTL_SECONDS = 300;

export const MCP_DECK_DOWNLOAD_FAILED_MESSAGE =
  'Something broke on our end. Try again — if it keeps failing, email support@2anki.net.';

const OBJECT_ID_PLACEHOLDER = '[object-id]';

export interface DeckPresigner {
  getPresignedUrl(
    key: string,
    expiresSeconds?: number,
    filename?: string
  ): Promise<string>;
}

export type ResolveMcpDeckDownloadResult =
  | { kind: 'redirect'; url: string; owner: number }
  | { kind: 'not_found' };

function describeFailureWithoutObjectId(failure: unknown, objectId: string) {
  const hide = (text: string | undefined) =>
    text?.replaceAll(objectId, OBJECT_ID_PLACEHOLDER);
  if (failure instanceof Error) {
    return {
      name: failure.name,
      code: (failure as { code?: unknown }).code,
      message: hide(failure.message),
      stack: hide(failure.stack),
    };
  }
  return { message: hide(String(failure)) };
}

export class ResolveMcpDeckDownloadUseCase {
  constructor(
    private readonly uploads: IUploadRepository,
    private readonly storage: DeckPresigner
  ) {}

  async resolve(objectId: string): Promise<ResolveMcpDeckDownloadResult> {
    try {
      return await this.resolveStoredDeck(objectId);
    } catch (failure) {
      console.error(
        '[mcp-deck-download] resolving the deck failed',
        describeFailureWithoutObjectId(failure, objectId)
      );
      throw new HttpCodedError(
        MCP_DECK_DOWNLOAD_FAILED_MESSAGE,
        500,
        'unknown'
      );
    }
  }

  private async resolveStoredDeck(
    objectId: string
  ): Promise<ResolveMcpDeckDownloadResult> {
    const upload = await this.uploads.findConnectorDeckByObjectId(objectId);
    if (upload == null || upload.key == null) {
      return { kind: 'not_found' };
    }
    const filename = upload.filename ?? 'deck.apkg';
    const url = await this.storage.getPresignedUrl(
      upload.key,
      MCP_DECK_PRESIGN_TTL_SECONDS,
      filename
    );
    return { kind: 'redirect', url, owner: upload.owner };
  }
}
