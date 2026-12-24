import crypto from 'crypto';
import { ownValue } from '../../../lib/misc/ownValue';

const CONSENT_TOKEN_CONTEXT = 'mcp-consent:v1:';

export function computeConsentToken(
  sessionToken: string,
  secret: string
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(CONSENT_TOKEN_CONTEXT + sessionToken)
    .digest('hex');
}

export function consentTokenMatches(
  expected: string,
  submitted: unknown
): boolean {
  if (typeof submitted !== 'string' || submitted.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(
    Buffer.from(expected, 'utf-8'),
    Buffer.from(submitted, 'utf-8')
  );
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface ConsentPageInput {
  actionPath: string;
  clientName: string;
  redirectUri: string;
  clientHost?: string;
  scopes: string[];
  csrf: string;
  fields: Record<string, string | undefined>;
}

const KNOWN_WEB_HOSTS = new Set([
  'claude.ai',
  'chatgpt.com',
  'chat.openai.com',
]);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const BRAND_NAME_PATTERN = /claude|chatgpt|openai|anthropic|2anki/i;

export interface ClientIdentity {
  label: string;
  host: string;
  verified: boolean;
}

export function describeClient(
  clientName: string,
  redirectUri: string
): ClientIdentity {
  let host = '';
  let protocol = '';
  try {
    const parsed = new URL(redirectUri);
    host = parsed.hostname.toLowerCase();
    protocol = parsed.protocol;
  } catch {
    host = '';
  }
  const verified =
    LOOPBACK_HOSTS.has(host) ||
    (protocol === 'https:' && KNOWN_WEB_HOSTS.has(host));
  const claimsBrand = BRAND_NAME_PATTERN.test(clientName);
  const label = claimsBrand && !verified && host !== '' ? host : clientName;
  return { label, host, verified };
}

const SCOPE_LINES: Record<string, string[]> = {
  mcp: [
    'List your decks',
    "Preview a deck's cards",
    'Create decks from your content',
    'Read photos you send into cards (a photo is sent to Claude, by Anthropic)',
  ],
};

const FALLBACK_SCOPE_LINE = 'Access your 2anki decks and conversions';

function scopeLinesFor(scopes: string[]): string[] {
  const lines = scopes.flatMap(
    (scope) => ownValue(SCOPE_LINES, scope) ?? [FALLBACK_SCOPE_LINE]
  );
  return lines.length > 0 ? lines : [FALLBACK_SCOPE_LINE];
}

const CHECK_ICON =
  '<svg class="consent-check" aria-hidden="true" focusable="false" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.5 3.5L13 4.5" /></svg>';

function hiddenInput(name: string, value: string): string {
  return `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(
    value
  )}" />`;
}

const CONSENT_STYLES = `
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px 16px;
      background-color: #f9fafb;
      font-family: 'Inter', 'Inter Fallback', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      color: #1f2937;
      -webkit-font-smoothing: antialiased;
    }
    .consent-card {
      width: 100%;
      max-width: 420px;
      background-color: #ffffff;
      border: 1px solid #e5e7eb;
      border-radius: 12px;
      padding: 32px 28px;
    }
    .consent-logo {
      display: block;
      margin: 0 auto 20px;
      height: auto;
    }
    .consent-title {
      margin: 0 0 12px;
      font-size: 20px;
      font-weight: 600;
      text-align: center;
      color: #1f2937;
    }
    .consent-ask {
      margin: 0 0 20px;
      font-size: 15px;
      line-height: 1.5;
      text-align: center;
      color: #1f2937;
    }
    .consent-scopes {
      list-style: none;
      margin: 0 0 28px;
      padding: 0;
    }
    .consent-scopes li {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      margin: 0 0 12px;
      font-size: 15px;
      line-height: 1.45;
      color: #1f2937;
    }
    .consent-scopes li:last-child { margin-bottom: 0; }
    .consent-check {
      flex: 0 0 auto;
      width: 16px;
      height: 16px;
      margin-top: 2px;
      color: #2563eb;
    }
    .consent-actions {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .consent-btn {
      width: 100%;
      padding: 12px 16px;
      font-size: 15px;
      font-weight: 600;
      font-family: inherit;
      border-radius: 8px;
      cursor: pointer;
    }
    .consent-btn-primary {
      background-color: #2563eb;
      color: #ffffff;
      border: 1px solid #2563eb;
    }
    .consent-btn-secondary {
      background-color: transparent;
      color: #1f2937;
      border: 1px solid #e5e7eb;
    }
    .consent-btn:focus-visible {
      outline: 2px solid #3b82f6;
      outline-offset: 2px;
    }
    .consent-redirect {
      margin: 0 0 12px;
      font-size: 14px;
      text-align: center;
      color: #6b7280;
      overflow-wrap: anywhere;
    }
    .consent-warning {
      margin: 0 0 16px;
      padding: 10px 12px;
      font-size: 14px;
      line-height: 1.5;
      color: #92400e;
      background-color: #fef3c7;
      border: 1px solid #fcd34d;
      border-radius: 8px;
    }
    .consent-reassure {
      margin: 20px 0 0;
      font-size: 13px;
      line-height: 1.5;
      text-align: center;
      color: #6b7280;
    }
    .consent-reassure p { margin: 0 0 6px; }
    .consent-reassure p:last-child { margin-bottom: 0; }
    .consent-next {
      margin: 20px 0;
      padding: 12px 14px;
      font-size: 14px;
      line-height: 1.5;
      background-color: #f9fafb;
      border: 1px solid #e5e7eb;
      border-radius: 8px;
    }
    .consent-next p { margin: 0; }
    .consent-next-ask {
      margin-top: 4px;
      font-weight: 600;
    }
    .consent-footer {
      margin: 24px 0 0;
      font-size: 12px;
      text-align: center;
      color: #6b7280;
    }
    @media (prefers-color-scheme: dark) {
      body { background-color: #1f2937; color: #e5e7eb; }
      .consent-card { background-color: #111827; border-color: #374151; }
      .consent-title, .consent-ask, .consent-scopes li { color: #e5e7eb; }
      .consent-check { color: #60a5fa; }
      .consent-btn-secondary { color: #e5e7eb; border-color: #374151; }
      .consent-reassure, .consent-footer, .consent-redirect { color: #9ca3af; }
      .consent-next { background-color: #1f2937; border-color: #374151; }
      .consent-warning { color: #fde68a; background-color: #422006; border-color: #92400e; }
    }`;

export function renderConsentPage(input: ConsentPageInput): string {
  const hidden = Object.entries(input.fields)
    .filter(([, value]) => value != null && value !== '')
    .map(([name, value]) => hiddenInput(name, value as string))
    .join('\n      ');
  const scopeList = scopeLinesFor(input.scopes)
    .map((line) => `<li>${CHECK_ICON}<span>${escapeHtml(line)}</span></li>`)
    .join('\n        ');
  const identity = describeClient(input.clientName, input.redirectUri);
  const clientName = escapeHtml(identity.label);
  const redirectHost = escapeHtml(identity.host);
  const redirectLine =
    redirectHost === ''
      ? ''
      : `<p class="consent-redirect">After you approve, you'll go back to <strong>${redirectHost}</strong>.</p>`;
  const unverifiedNotice = identity.verified
    ? ''
    : `<p class="consent-warning" role="note">2anki hasn't verified this app. Only approve if you started this connection yourself.</p>`;
  const clientIdentity =
    input.clientHost == null
      ? ''
      : `<p>${clientName} is identified by <strong>${escapeHtml(
          input.clientHost
        )}</strong>.</p>`;
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>Connect to 2anki</title>
    <style>${CONSENT_STYLES}
    </style>
  </head>
  <body>
    <main class="consent-card">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="https://2anki.net/mascot/navbar-logo-dark.png" />
        <img class="consent-logo" src="https://2anki.net/mascot/navbar-logo.png" alt="2anki" width="96" />
      </picture>
      <h1 class="consent-title">Connect ${clientName} to 2anki</h1>
      ${redirectLine}
      ${unverifiedNotice}
      <p class="consent-ask">${clientName} wants access to your 2anki account. It will be able to:</p>
      <ul class="consent-scopes">
        ${scopeList}
      </ul>
      <div class="consent-next">
        <p>Once connected, paste your notes into a chat and ask:</p>
        <p class="consent-next-ask"><q>Use 2anki to make Anki flashcards from these notes.</q></p>
      </div>
      <form method="post" action="${escapeHtml(input.actionPath)}">
        ${hidden}
        ${hiddenInput('csrf', input.csrf)}
        <div class="consent-actions">
          <button type="submit" name="consent" value="approve" class="consent-btn consent-btn-primary">Allow access</button>
          <button type="submit" name="consent" value="deny" class="consent-btn consent-btn-secondary">Cancel</button>
        </div>
      </form>
      <div class="consent-reassure">
        ${clientIdentity}
        <p>New decks count toward your monthly card limit, the same as on the web.</p>
        <p>You can disconnect ${clientName} anytime in your account settings.</p>
      </div>
      <p class="consent-footer">2anki.net</p>
    </main>
  </body>
</html>`;
}
