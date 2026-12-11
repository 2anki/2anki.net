import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB_SRC = resolve(__dirname, '../..');
const SESSION_CTA_DIR = 'components/SessionCta/';

const SESSION_READ = /user\??\.id\b|hasSessionHint\(\)/i;
const CALL_TO_ACTION = /<Link\b|<a\b|<button\b|\bt\(/;

const SITES_AWAITING_MIGRATION: Readonly<Record<string, number>> = {
  'pages/UploadPage/components/UploadForm/UploadForm.tsx showSignInPrompt': 2,
};

function withoutStrings(source: string): string {
  return source
    .replace(/`[^`]*`/g, '``')
    .replace(/'[^'\n]*'/g, "''")
    .replace(/"[^"\n]*"/g, '""');
}

function sessionDerivedNames(source: string): Set<string> {
  const declarations = Array.from(
    source.matchAll(/(?:const|let)\s+(\w+)\s*=\s*([^;]+);/g),
    (match) => ({ name: match[1], value: match[2] })
  );
  const names = new Set<string>();
  const readsSession = (value: string) =>
    SESSION_READ.test(value) ||
    Array.from(names).some((name) => new RegExp(`\\b${name}\\b`).test(value));
  let grew = true;
  while (grew) {
    grew = false;
    for (const { name, value } of declarations) {
      if (!names.has(name) && readsSession(value)) {
        names.add(name);
        grew = true;
      }
    }
  }
  return names;
}

function bracedExpressionAt(source: string, open: number): string {
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    if (source[index] === '}') depth -= 1;
    if (depth === 0) return source.slice(open, index + 1);
  }
  return source.slice(open);
}

function sessionChosenCallsToAction(source: string): string[] {
  const code = withoutStrings(source);
  const lineOf = (index: number) => code.slice(0, index).split('\n').length;
  const sites: string[] = [];
  for (const name of Array.from(sessionDerivedNames(code))) {
    const choosesOn = `\\{\\s*!?${name}\\s*\\?(?![.?])`;
    for (const match of code.matchAll(new RegExp(choosesOn, 'g'))) {
      const index = match.index ?? 0;
      const isLinkTarget = /\b(?:to|href)=$/.test(code.slice(0, index));
      if (
        isLinkTarget ||
        CALL_TO_ACTION.test(bracedExpressionAt(code, index))
      ) {
        sites.push(`${name}:${lineOf(index)}`);
      }
    }
  }
  return sites;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

function sitesOutsideSessionCta(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const path of sourceFiles(WEB_SRC)) {
    const file = relative(WEB_SRC, path);
    if (file.startsWith(SESSION_CTA_DIR) || file.startsWith('test/')) continue;
    for (const site of sessionChosenCallsToAction(readFileSync(path, 'utf8'))) {
      const key = `${file} ${site.split(':')[0]}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return counts;
}

const PHOTO_START_BEFORE_5628_FIX = `
export function PhotoToDeckStart({ source }: Readonly<Props>) {
  const { data } = useUserLocals();
  const signedIn = data?.user?.id != null;
  return (
    <Link to={signedIn ? PHOTO_TO_DECK_PATH : signUpThenPhotoToDeck(source)}>
      {signedIn
        ? t('upload.form.tryPhotoToDeck')
        : t('upload.form.imagesCreateAccount')}
    </Link>
  );
}`;

const PHOTO_START_AFTER_5628_FIX = `
export function PhotoToDeckStart({ source }: Readonly<Props>) {
  const { data } = useUserLocals();
  const sessionUser = data?.user;
  const loadedSignedIn = sessionUser == null ? null : sessionUser.id != null;
  const signedIn = loadedSignedIn ?? hasSessionHint();
  return (
    <Link to={signedIn ? PHOTO_TO_DECK_PATH : signUpThenPhotoToDeck(source)}>
      {signedIn ? t('upload.form.tryPhotoToDeck') : t('upload.form.imagesCreateAccount')}
    </Link>
  );
}`;

describe('session-aware calls to action', () => {
  it('flags a start link that picks sign-up from an unloaded session, as #5628 first shipped', () => {
    expect(sessionChosenCallsToAction(PHOTO_START_BEFORE_5628_FIX)).toEqual([
      'signedIn:6',
      'signedIn:7',
    ]);
  });

  it('flags a start link that picks its copy from the sign-in hint', () => {
    expect(sessionChosenCallsToAction(PHOTO_START_AFTER_5628_FIX)).toEqual([
      'signedIn:8',
      'signedIn:9',
    ]);
  });

  it('leaves a session-gated notice with no call to action alone', () => {
    const source = `
const isLoggedIn = userLocals?.user?.id != null;
<LimitWall notice={isLoggedIn ? (<PastDueNotice surface={REF} />) : null} />;`;
    expect(sessionChosenCallsToAction(source)).toEqual([]);
  });

  it('leaves a choice that does not read the session alone', () => {
    const source = `
const open = useState(false);
<button>{open ? t('close') : t('open')}</button>;`;
    expect(sessionChosenCallsToAction(source)).toEqual([]);
  });

  it('routes every session-aware call to action through SessionCta', () => {
    expect(
      sitesOutsideSessionCta(),
      'Pick sign-in-dependent CTA copy or targets with <SessionCta>; when a listed site moves onto it, lower its count'
    ).toEqual(SITES_AWAITING_MIGRATION);
  });
});
