export interface NotionProvenAddressStore {
  listNotionProvenAccounts(afterId: number, limit: number): Promise<number[]>;
  confirmNotionProvenAccounts(ids: number[]): Promise<number>;
}

export interface BackfillOptions {
  write: boolean;
  batchSize: number;
}

export interface BackfillResult {
  matched: number;
  written: number;
}

export async function backfillNotionEmailVerified(
  store: NotionProvenAddressStore,
  options: BackfillOptions
): Promise<BackfillResult> {
  const result: BackfillResult = { matched: 0, written: 0 };
  let afterId = 0;
  for (;;) {
    const page = await store.listNotionProvenAccounts(
      afterId,
      options.batchSize
    );
    if (page.length === 0) break;
    result.matched += page.length;
    if (options.write) {
      result.written += await store.confirmNotionProvenAccounts(page);
    }
    afterId = page[page.length - 1];
  }
  return result;
}
