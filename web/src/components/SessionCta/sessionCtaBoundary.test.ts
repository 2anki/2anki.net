import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB_SRC = resolve(__dirname, '../..');
const SESSION_CTA_DIR = 'components/SessionCta/';

const SESSION_READ = /user\??\.id\b|hasSessionHint\(\)/i;
const CALL_TO_ACTION = /<Link\b|<a\b|<button\b|\bt\(/;

const SITES_AWAITING_MIGRATION: Readonly<Record<string, number>> = {
  'components/NavigationBar/components/RightSide.tsx isLoggedIn': 1,
  'pages/PricingPage/PricingPage.tsx showContextBanner': 1,
  'pages/UploadPage/components/UploadForm/UploadForm.tsx isAuthenticated': 1,
  'pages/UploadPage/components/UploadForm/UploadForm.tsx showAnonCapHint': 1,
  'pages/UploadPage/components/UploadForm/UploadForm.tsx showSignInPrompt': 3,
};

function withoutStrings(source: string): string {
  return source
    .replace(/`[^`]*`/g, '``')
    .replace(/'[^'\n]*'/g, "''")
    .replace(/"[^"\n]*"/g, '""');
}

const SESSION_FLAG_NAME =
  /\b(?:is)?(?:logged|signed)In\b|\bisAuthenticated\b/gi;
const CALL_OTHER_THAN_HINT = /\b(?!hasSessionHint\b)\w+\s*\(/;

function sessionDerivedNames(source: string): Set<string> {
  const declarations = Array.from(
    source.matchAll(/(?:const|let)\s+(\w+)\s*=\s*([^;]+);/g),
    (match) => ({ name: match[1], value: match[2] })
  );
  const flags = new Set<string>(source.match(SESSION_FLAG_NAME) ?? []);
  const readsSession = (value: string) =>
    !CALL_OTHER_THAN_HINT.test(value) &&
    (SESSION_READ.test(value) ||
      Array.from(flags).some((flag) =>
        new RegExp(`\\b${flag}\\b`).test(value)
      ));
  const names = new Set(flags);
  for (const { name, value } of declarations) {
    if (readsSession(value)) names.add(name);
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

const CLOSERS: Readonly<Record<string, string>> = {
  '(': ')',
  '[': ']',
  '{': '}',
};

function leadingCondition(expression: string): string | null {
  const open: string[] = [];
  let lastAnd: number | null = null;
  for (let index = 0; index < expression.length; index += 1) {
    const char = expression[index];
    const next = expression[index + 1];
    if (char in CLOSERS) open.push(CLOSERS[char]);
    else if (char === open.at(-1)) open.pop();
    else if (open.length === 0 && char === '&' && next === '&') {
      lastAnd = index;
      index += 1;
    } else if (
      open.length === 0 &&
      char === '?' &&
      next !== '.' &&
      next !== '?' &&
      expression[index - 1] !== '?'
    ) {
      return expression.slice(0, index);
    }
  }
  return lastAnd == null ? null : expression.slice(0, lastAnd);
}

const OPERAND = String.raw`\(?\s*!?[\w.?]+(?:\s*[!=]==?\s*[\w.?]+)?\s*\)?`;
const SIMPLE_CONDITION = new RegExp(
  String.raw`^\s*\(?\s*${OPERAND}(?:\s*(?:\|\||&&)\s*${OPERAND})*\s*\)?\s*$`
);

function sessionChosenCallsToAction(source: string): string[] {
  const code = withoutStrings(source);
  const names = Array.from(sessionDerivedNames(code));
  const lineOf = (index: number) => code.slice(0, index).split('\n').length;
  const sites: string[] = [];
  for (const match of code.matchAll(/\{/g)) {
    const index = match.index ?? 0;
    const braced = bracedExpressionAt(code, index);
    const condition = leadingCondition(braced.slice(1, -1));
    if (condition == null || !SIMPLE_CONDITION.test(condition)) continue;
    const name = names.find((candidate) =>
      new RegExp(`\\b${candidate}\\b`).test(condition)
    );
    if (name == null) continue;
    const isLinkTarget = /\b(?:to|href)=$/.test(code.slice(0, index));
    if (isLinkTarget || CALL_TO_ACTION.test(braced)) {
      sites.push(`${name}:${lineOf(index)}`);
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

  it('flags a sign-in prompt gated on a signed-out session with &&', () => {
    const source = `
const isLoggedIn = userLocals?.user?.id != null;
{pageId == null && !isLoggedIn && (
  <p>{t('cardOptions.savedOnDevice')} <Link to="/login">{t('cardOptions.signIn')}</Link></p>
)}`;
    expect(sessionChosenCallsToAction(source)).toEqual(['isLoggedIn:3']);
  });

  it('flags a compound condition that picks the limit wall offers', () => {
    const source = `
const showSignInPrompt = userLocals != null && !isAuthenticated;
{(passFirst || !showSignInPrompt) && !isFileSize ? (
  <PassFirstOffer />
) : (
  <div><Link to="/register">{t('signUpFree')}</Link></div>
)}`;
    expect(sessionChosenCallsToAction(source)).toEqual(['showSignInPrompt:3']);
  });

  it('flags a navigation item gated on a signed-in prop', () => {
    const source = `
export function RightSide({ path, isLoggedIn }: Readonly<RightSideProps>) {
  return (
    <div>
      {!isLoggedIn && <NavbarItem href="/app/">{t('nav.download')}</NavbarItem>}
    </div>
  );
}`;
    expect(sessionChosenCallsToAction(source)).toEqual(['isLoggedIn:5']);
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
