import vendoredBlocklist from './disposableEmailDomains.json';
import { lookupMailHosts } from './lookupMailHosts';

export type MailHostLookup = (domain: string) => Promise<string[]>;

const ALLOWED_PRIVACY_DOMAINS = new Set([
  'privaterelay.appleid.com',
  'duck.com',
  'mozmail.com',
  'proton.me',
  'protonmail.com',
  'protonmail.ch',
  'pm.me',
]);

const THROWAWAY_MAIL_HOSTS = [
  '10minutemail.com',
  'yopmail.com',
  'wabblywabble.com',
  'wallywatts.com',
];

const BLOCKED_DOMAINS = new Set<string>(vendoredBlocklist.domains);

function emailDomain(email: string): string | null {
  const at = email.lastIndexOf('@');
  if (at < 0) return null;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.$/, '');
  return domain.length > 0 ? domain : null;
}

function domainAndParents(domain: string): string[] {
  const labels = domain.split('.');
  const candidates: string[] = [];
  for (let start = 0; start < labels.length - 1; start++) {
    candidates.push(labels.slice(start).join('.'));
  }
  return candidates;
}

function matchesAny(domain: string, listed: Set<string>): boolean {
  return domainAndParents(domain).some((candidate) => listed.has(candidate));
}

function isThrowawayMailHost(exchange: string): boolean {
  const host = exchange.trim().toLowerCase().replace(/\.$/, '');
  return THROWAWAY_MAIL_HOSTS.some(
    (throwaway) => host === throwaway || host.endsWith(`.${throwaway}`)
  );
}

function screenableDomain(email: string): string | null {
  const domain = emailDomain(email);
  if (domain == null || matchesAny(domain, ALLOWED_PRIVACY_DOMAINS)) {
    return null;
  }
  return domain;
}

export function isDisposableEmailDomain(email: string): boolean {
  const domain = screenableDomain(email);
  return domain != null && matchesAny(domain, BLOCKED_DOMAINS);
}

export async function isOnThrowawayMailHost(
  email: string,
  lookup: MailHostLookup = lookupMailHosts
): Promise<boolean> {
  const domain = screenableDomain(email);
  if (domain == null) return false;
  try {
    const hosts = await lookup(domain);
    return hosts.some(isThrowawayMailHost);
  } catch {
    return false;
  }
}

export async function isDisposableEmail(
  email: string,
  lookup: MailHostLookup = lookupMailHosts
): Promise<boolean> {
  if (isDisposableEmailDomain(email)) return true;
  return isOnThrowawayMailHost(email, lookup);
}
