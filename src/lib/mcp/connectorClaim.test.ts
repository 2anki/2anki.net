import {
  CONNECTOR_CLAIM_TTL_SECONDS,
  createConnectorClaim,
  readConnectorClaim,
} from './connectorClaim';

const SECRET = 'test-secret';
const NOW = new Date('2026-12-14T12:00:00Z');
const later = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

describe('connector pass claim', () => {
  const token = createConnectorClaim(42, NOW, SECRET)!;

  it('names the account until it expires', () => {
    expect(
      readConnectorClaim(token, later(CONNECTOR_CLAIM_TTL_SECONDS - 1), SECRET)
    ).toBe(42);
    expect(
      readConnectorClaim(token, later(CONNECTOR_CLAIM_TTL_SECONDS), SECRET)
    ).toBeNull();
  });

  it.each([
    ['another account id', token.replace(/^42\./, '43.')],
    ['a longer expiry', token.replace(/\.\d+\./, '.9999999999.')],
    [
      'a changed signature',
      `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`,
    ],
    ['free text', 'claim'],
    ['nothing', undefined],
    ['a list', [token]],
  ])('rejects %s', (_name, value) => {
    expect(readConnectorClaim(value, NOW, SECRET)).toBeNull();
  });

  it('rejects a token signed with another secret', () => {
    expect(readConnectorClaim(token, NOW, 'other-secret')).toBeNull();
  });

  it('makes no token without a secret', () => {
    expect(createConnectorClaim(42, NOW, '')).toBeNull();
  });
});
