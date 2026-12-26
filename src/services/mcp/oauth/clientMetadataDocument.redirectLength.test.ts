import {
  ClientMetadataDocumentError,
  parseClientMetadataDocument,
} from './clientMetadataDocument';

const CLIENT_ID = 'https://claude.ai/oauth/claude-code-client-metadata';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';

const documentWith = (redirectUri: string) =>
  JSON.stringify({
    client_id: CLIENT_ID,
    client_name: 'Claude',
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'none',
  });

describe('parseClientMetadataDocument redirect URI length cap', () => {
  it('keeps resolving the short claude.ai callback', () => {
    const client = parseClientMetadataDocument(
      CLIENT_ID,
      documentWith(CALLBACK)
    );
    expect(client.redirect_uris).toEqual([CALLBACK]);
  });

  it('refuses a document whose redirect URI is over 2048 characters', () => {
    const longUri = `${CALLBACK}?pad=${'a'.repeat(2048)}`;
    let caught: unknown;
    try {
      parseClientMetadataDocument(CLIENT_ID, documentWith(longUri));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ClientMetadataDocumentError);
    expect(caught).toMatchObject({ reason: 'invalid_redirect_uris' });
  });
});
