import { Resolver } from 'node:dns/promises';

export const MX_LOOKUP_TIMEOUT_MS = 2000;

type ResolveMx = (domain: string) => Promise<Array<{ exchange: string }>>;

const resolver = new Resolver({ timeout: MX_LOOKUP_TIMEOUT_MS, tries: 1 });

const resolveWithSystemResolver: ResolveMx = (domain) =>
  resolver.resolveMx(domain);

export async function lookupMailHosts(
  domain: string,
  resolveMx: ResolveMx = resolveWithSystemResolver
): Promise<string[]> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<string[]>((resolve) => {
    timer = setTimeout(() => resolve([]), MX_LOOKUP_TIMEOUT_MS);
  });
  const resolved = resolveMx(domain).then(
    (records) => records.map((record) => record.exchange),
    () => []
  );
  try {
    return await Promise.race([resolved, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
