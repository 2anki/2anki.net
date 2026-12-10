export interface BackfillStore {
  listUnflaggedAccounts(
    afterId: number,
    limit: number
  ): Promise<Array<{ id: number; email: string }>>;
  flagDisposableEmail(ids: number[]): Promise<number>;
}

export interface BackfillOptions {
  write: boolean;
  batchSize: number;
  screen: (email: string) => Promise<boolean>;
}

export interface BackfillResult {
  scanned: number;
  flagged: number;
  written: number;
}

function domainOf(email: string): string {
  return email
    .slice(email.lastIndexOf('@') + 1)
    .trim()
    .toLowerCase();
}

export async function backfillDisposableEmail(
  store: BackfillStore,
  options: BackfillOptions
): Promise<BackfillResult> {
  const verdicts = new Map<string, Promise<boolean>>();
  const result: BackfillResult = { scanned: 0, flagged: 0, written: 0 };
  let afterId = 0;
  for (;;) {
    const page = await store.listUnflaggedAccounts(afterId, options.batchSize);
    if (page.length === 0) break;
    const matches: number[] = [];
    for (const account of page) {
      const domain = domainOf(account.email);
      let verdict = verdicts.get(domain);
      if (verdict == null) {
        verdict = options.screen(account.email);
        verdicts.set(domain, verdict);
      }
      if (await verdict) matches.push(account.id);
    }
    result.scanned += page.length;
    result.flagged += matches.length;
    if (options.write && matches.length > 0) {
      result.written += await store.flagDisposableEmail(matches);
    }
    afterId = page[page.length - 1].id;
  }
  return result;
}
