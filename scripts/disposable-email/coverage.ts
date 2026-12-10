import {
  isDisposableEmailDomain,
  isOnThrowawayMailHost,
  type MailHostLookup,
} from '../../src/lib/User/disposableEmail/isDisposableEmail';

export interface DomainCount {
  domain: string;
  accounts: number;
}

export interface Caught {
  domains: number;
  accounts: number;
}

export interface CoverageReport {
  domains: number;
  accounts: number;
  list: Caught;
  mailHost: Caught;
  mailHostOnly: Caught;
  either: Caught;
}

const WHOLE_NUMBER = /^\d+$/;
const LOOKUP_CONCURRENCY = 16;

export function parseDomainCounts(text: string): DomainCount[] {
  const rows: DomainCount[] = [];
  for (const line of text.split('\n')) {
    const [domain, count] = line.trim().split('\t');
    if (domain == null || count == null || !WHOLE_NUMBER.test(count)) continue;
    rows.push({ domain: domain.toLowerCase(), accounts: Number(count) });
  }
  return rows;
}

function add(caught: Caught, row: DomainCount): Caught {
  return {
    domains: caught.domains + 1,
    accounts: caught.accounts + row.accounts,
  };
}

async function mailHostVerdicts(
  rows: DomainCount[],
  lookup: MailHostLookup | undefined
): Promise<boolean[]> {
  const verdicts: boolean[] = new Array(rows.length).fill(false);
  let next = 0;
  const worker = async () => {
    while (next < rows.length) {
      const index = next++;
      verdicts[index] = await isOnThrowawayMailHost(
        `probe@${rows[index].domain}`,
        lookup
      );
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(LOOKUP_CONCURRENCY, rows.length) }, worker)
  );
  return verdicts;
}

export async function measureCoverage(
  rows: DomainCount[],
  lookup?: MailHostLookup
): Promise<CoverageReport> {
  const none: Caught = { domains: 0, accounts: 0 };
  const report: CoverageReport = {
    domains: rows.length,
    accounts: rows.reduce((sum, row) => sum + row.accounts, 0),
    list: none,
    mailHost: none,
    mailHostOnly: none,
    either: none,
  };
  const onMailHost = await mailHostVerdicts(rows, lookup);
  rows.forEach((row, index) => {
    const listed = isDisposableEmailDomain(`probe@${row.domain}`);
    const hosted = onMailHost[index];
    if (listed) report.list = add(report.list, row);
    if (hosted) report.mailHost = add(report.mailHost, row);
    if (hosted && !listed) report.mailHostOnly = add(report.mailHostOnly, row);
    if (listed || hosted) report.either = add(report.either, row);
  });
  return report;
}

function share(part: number, whole: number): string {
  return whole === 0 ? '0.0%' : `${((part / whole) * 100).toFixed(1)}%`;
}

function line(label: string, caught: Caught, report: CoverageReport): string {
  return `${label}: ${caught.domains} domains (${share(caught.domains, report.domains)}), ${caught.accounts} accounts (${share(caught.accounts, report.accounts)})`;
}

export function formatCoverage(report: CoverageReport): string {
  return [
    `measured: ${report.domains} domains, ${report.accounts} accounts`,
    line('domain list', report.list, report),
    line('mail host', report.mailHost, report),
    line('mail host only', report.mailHostOnly, report),
    line('either signal', report.either, report),
  ].join('\n');
}
