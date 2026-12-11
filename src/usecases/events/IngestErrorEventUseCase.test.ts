import {
  ErrorEventInsert,
  IErrorEventRepository,
} from '../../data_layer/ErrorEventRepository';
import { IngestErrorEventUseCase } from './IngestErrorEventUseCase';

function makeRepository(): IErrorEventRepository & {
  inserts: ErrorEventInsert[];
} {
  const inserts: ErrorEventInsert[] = [];
  return {
    inserts,
    async insert(row: ErrorEventInsert) {
      inserts.push(row);
    },
    async existsWithinWindow() {
      return false;
    },
    async listGroups() {
      return [];
    },
    async countGroups() {
      return 0;
    },
    async latestSamples() {
      return [];
    },
    async resolveGroup() {},
    async reopenGroup() {},
  };
}

function ingest(repository: IErrorEventRepository, url: string | null) {
  return new IngestErrorEventUseCase(repository).execute({
    source: 'web',
    payload: { message: 'Something broke', url },
    ipHash: 'ip-hash',
  });
}

describe('IngestErrorEventUseCase', () => {
  it.each([
    [
      'a returning pass buyer',
      'https://2anki.net/upload?pass_session=cs_live_a1B2c3D4e5F6g7',
      'https://2anki.net/upload?pass_session=<stripe_id>',
    ],
    [
      'a returning plan buyer',
      'https://2anki.net/upload?checkout=success&session_id=cs_test_a1B2c3D4e5F6g7',
      'https://2anki.net/upload?checkout=success&session_id=<stripe_id>',
    ],
  ])(
    'stores the page of %s without the Checkout Session id',
    async (_buyer, url, stored) => {
      const repository = makeRepository();

      await ingest(repository, url);

      expect(repository.inserts[0].url).toBe(stored);
    }
  );

  it('stores a page without Stripe ids as it arrived', async () => {
    const repository = makeRepository();

    await ingest(repository, 'https://2anki.net/upload?ref=mcp');

    expect(repository.inserts[0].url).toBe('https://2anki.net/upload?ref=mcp');
  });

  it('stores no page when the report has none', async () => {
    const repository = makeRepository();

    await ingest(repository, null);

    expect(repository.inserts[0].url).toBeNull();
  });
});
