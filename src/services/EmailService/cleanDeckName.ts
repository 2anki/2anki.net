import tlds from 'tlds';

const NEUTRAL_DECK_NAME = 'Untitled deck';
const MAX_DECK_NAME_CHARACTERS = 120;
const TOP_LEVEL_DOMAINS = new Set(tlds);

const INVISIBLE_CHARACTERS =
  /[\u00AD\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
const CONTROL_CHARACTERS = /[\p{Cc}\u2028\u2029]+/gu;
const JOINERS = /[\u200C\u200D]/g;
const URL_WITH_SCHEME =
  /:\/\/|\b(?:mailto|tel|sms|facetime|xmpp|magnet|skype|callto):./i;
const WWW_HOST = /(?<![a-z])www[.\u3002]/i;
const IP_ADDRESS_WITH_PATH_OR_PORT = /\d{1,3}(?:\.\d{1,3}){3}[:/]/;
const DOTTED_RUN =
  /[\p{L}\p{M}\p{N}\u200C\u200D_-]+(?:[.\u3002][\p{L}\p{M}\p{N}\u200C\u200D_-]+)+/gu;
const LATIN_DOMAIN_BEFORE_ANOTHER_SCRIPT =
  /^[a-z]+(?=[^\p{Script=Latin}\p{M}\p{N}_-])/u;

function isTopLevelDomain(label: string): boolean {
  const name = label.replace(JOINERS, '').toLowerCase();
  if (name.startsWith('xn--') || TOP_LEVEL_DOMAINS.has(name)) return true;
  const latinStart = LATIN_DOMAIN_BEFORE_ANOTHER_SCRIPT.exec(name);
  return latinStart != null && TOP_LEVEL_DOMAINS.has(latinStart[0]);
}

function hasBareDomain(word: string): boolean {
  return (word.match(DOTTED_RUN) ?? []).some((run) =>
    run
      .split(/[.\u3002]/)
      .slice(1)
      .some(isTopLevelDomain)
  );
}

function becomesLink(word: string): boolean {
  const asRead = word.normalize('NFKC');
  return (
    URL_WITH_SCHEME.test(asRead) ||
    WWW_HOST.test(asRead) ||
    IP_ADDRESS_WITH_PATH_OR_PORT.test(asRead) ||
    hasBareDomain(asRead)
  );
}

function withoutLinks(name: string): string {
  const unlinked = name.replace(/\S+/g, (word) =>
    becomesLink(word) ? '' : word
  );
  if (unlinked === name) return name;
  const tidied = unlinked.replace(/ {2,}/g, () => ' ').trim();
  return /[\p{L}\p{N}\p{S}]/u.test(tidied) ? tidied : '';
}

export function cleanDeckName(title: unknown): string {
  if (typeof title !== 'string') return NEUTRAL_DECK_NAME;
  const printable = title
    .replace(INVISIBLE_CHARACTERS, () => '')
    .replace(CONTROL_CHARACTERS, () => ' ')
    .trim();
  const capped = Array.from(printable)
    .slice(0, MAX_DECK_NAME_CHARACTERS)
    .join('')
    .trim();
  return withoutLinks(capped) || NEUTRAL_DECK_NAME;
}
