import fs from 'node:fs';
import path from 'node:path';

import {
  computeConsentToken,
  consentTokenMatches,
  renderConsentPage,
} from './consent';

const SECRET = 'unit-test-secret';

describe('consent CSRF token', () => {
  it('is deterministic for a session but differs across sessions', () => {
    const a = computeConsentToken('session-a', SECRET);
    expect(computeConsentToken('session-a', SECRET)).toBe(a);
    expect(computeConsentToken('session-b', SECRET)).not.toBe(a);
  });

  it('changes when the signing secret changes', () => {
    expect(computeConsentToken('s', SECRET)).not.toBe(
      computeConsentToken('s', 'other-secret')
    );
  });

  it('matches only the exact token and rejects forgeries and bad shapes', () => {
    const token = computeConsentToken('session', SECRET);
    expect(consentTokenMatches(token, token)).toBe(true);
    expect(consentTokenMatches(token, 'forged')).toBe(false);
    expect(consentTokenMatches(token, token + 'x')).toBe(false);
    expect(consentTokenMatches(token, undefined)).toBe(false);
    expect(consentTokenMatches(token, 42)).toBe(false);
  });
});

describe('renderConsentPage', () => {
  it('embeds the OAuth params as hidden fields plus a CSRF field', () => {
    const html = renderConsentPage({
      actionPath: '/authorize',
      clientName: 'Claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      scopes: ['mcp'],
      csrf: 'csrf-token-123',
      fields: {
        client_id: 'abc',
        redirect_uri: 'https://claude.ai/callback',
        code_challenge: 'chal',
        state: 'xyz',
        empty: '',
      },
    });
    expect(html).toContain('name="csrf" value="csrf-token-123"');
    expect(html).toContain('name="client_id" value="abc"');
    expect(html).toContain('name="consent" value="approve"');
    expect(html).toContain('name="consent" value="deny"');
    expect(html).toContain('action="/authorize"');
    expect(html).not.toContain('name="empty"');
  });

  it('escapes a malicious client name to prevent HTML injection', () => {
    const html = renderConsentPage({
      actionPath: '/authorize',
      clientName: '<script>alert(1)</script>',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      scopes: [],
      csrf: 'x',
      fields: {},
    });
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('renders human-readable scope lines instead of the raw scope token', () => {
    const html = renderConsentPage({
      actionPath: '/authorize',
      clientName: 'Claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      scopes: ['mcp'],
      csrf: 'x',
      fields: {},
    });
    expect(html).toContain('List your decks');
    expect(html).toContain('Preview a deck&#39;s cards');
    expect(html).toContain('Create decks from your content');
    expect(html).not.toMatch(/<span>mcp<\/span>/);
  });

  it('tells the user that a photo is sent to Claude before they connect', () => {
    const html = renderConsentPage({
      actionPath: '/authorize',
      clientName: 'ChatGPT',
      redirectUri: 'https://chatgpt.com/connector/oauth/abc',
      scopes: ['mcp'],
      csrf: 'x',
      fields: {},
    });
    expect(html).toContain(
      'Read photos you send into cards (a photo is sent to Claude, by Anthropic)'
    );
  });

  it('does not mention photos for an unknown scope', () => {
    const html = renderConsentPage({
      actionPath: '/authorize',
      clientName: 'Claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      scopes: ['unknown-scope'],
      csrf: 'x',
      fields: {},
    });
    expect(html).not.toContain('photo');
  });

  it('falls back to a generic scope line for an unknown scope', () => {
    const html = renderConsentPage({
      actionPath: '/authorize',
      clientName: 'Claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      scopes: ['unknown-scope'],
      csrf: 'x',
      fields: {},
    });
    expect(html).toContain('Access your 2anki decks and conversions');
  });

  it('includes the mascot image and an inline style block', () => {
    const html = renderConsentPage({
      actionPath: '/authorize',
      clientName: 'Claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      scopes: ['mcp'],
      csrf: 'x',
      fields: {},
    });
    expect(html).toContain('src="https://2anki.net/mascot/navbar-logo.png"');
    expect(html).toContain('<style>');
  });

  it('swaps in the logo with a light word on a dark screen', () => {
    const html = renderConsentPage({
      actionPath: '/authorize',
      clientName: 'Claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      scopes: ['mcp'],
      csrf: 'x',
      fields: {},
    });

    expect(html).toContain(
      '<source media="(prefers-color-scheme: dark)" srcset="https://2anki.net/mascot/navbar-logo-dark.png" />'
    );
    expect(
      fs.existsSync(
        path.join(
          __dirname,
          '../../../../web/public/mascot/navbar-logo-dark.png'
        )
      )
    ).toBe(true);
  });

  it('centres the line that says where you go back to', () => {
    const html = renderConsentPage({
      actionPath: '/authorize',
      clientName: 'Claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      scopes: ['mcp'],
      csrf: 'x',
      fields: {},
    });

    expect(html).toMatch(/\.consent-redirect \{[^}]*text-align: center;/);
  });

  it('renders both buttons with the new labels while keeping approve/deny values', () => {
    const html = renderConsentPage({
      actionPath: '/authorize',
      clientName: 'Claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      scopes: ['mcp'],
      csrf: 'x',
      fields: {},
    });
    expect(html).toContain('name="consent" value="approve"');
    expect(html).toContain('name="consent" value="deny"');
    expect(html).toContain('>Allow access</button>');
    expect(html).toContain('>Cancel</button>');
  });

  describe('redirect host', () => {
    const render = (clientName: string, redirectUri: string) =>
      renderConsentPage({
        actionPath: '/authorize',
        clientName,
        redirectUri,
        scopes: ['mcp'],
        csrf: 'x',
        fields: {},
      });

    it('shows the redirect host and no warning for a known host', () => {
      const html = render('Claude', 'https://claude.ai/api/mcp/auth_callback');
      expect(html).toContain('<strong>claude.ai</strong>');
      expect(html).not.toContain("hasn't verified this app");
      expect(html).toContain('Connect Claude to 2anki');
    });

    it('treats a loopback client as known, including a brand name', () => {
      const html = render('Claude Code', 'http://localhost:54321/callback');
      expect(html).toContain('<strong>localhost</strong>');
      expect(html).not.toContain("hasn't verified this app");
      expect(html).toContain('Connect Claude Code to 2anki');
    });

    it('warns about an unknown host and keeps a neutral client name', () => {
      const html = render('Notes Helper', 'https://app.example.org/cb');
      expect(html).toContain('<strong>app.example.org</strong>');
      expect(html).toContain("hasn't verified this app");
      expect(html).toContain('Connect Notes Helper to 2anki');
    });

    it('shows the host instead of a brand name the host does not own', () => {
      const html = render('ChatGPT', 'https://evil.example.com/cb');
      expect(html).toContain('Connect evil.example.com to 2anki');
      expect(html).not.toContain('Connect ChatGPT to 2anki');
      expect(html).toContain("hasn't verified this app");
    });

    it('does not accept a lookalike host that only contains a known one', () => {
      const html = render('Claude', 'https://claude.ai.evil.example/cb');
      expect(html).toContain('Connect claude.ai.evil.example to 2anki');
      expect(html).toContain("hasn't verified this app");
    });

    it.each([
      'https://claude.ai@evil.example/cb',
      'http://claude.ai/cb',
      'not a url',
    ])('does not verify %s', (uri) => {
      expect(render('Claude', uri)).toContain("hasn't verified this app");
    });

    it.each(['http://127.0.0.1:8080/cb', 'http://[::1]:8080/cb'])(
      'verifies loopback %s',
      (uri) => {
        expect(render('Claude Code', uri)).not.toContain(
          "hasn't verified this app"
        );
      }
    );

    it('treats a client named 2anki on another host as a brand spoof', () => {
      expect(render('2anki', 'https://evil.example/cb')).toContain(
        'Connect evil.example to 2anki'
      );
    });
  });

  it('shows the redirect host and, for metadata-document clients, the client host', () => {
    const html = renderConsentPage({
      actionPath: '/authorize',
      clientName: 'Claude',
      redirectUri: 'http://localhost:5000/callback',
      clientHost: '<b>claude.ai</b>',
      scopes: ['mcp'],
      csrf: 'x',
      fields: {},
    });
    expect(html).toContain('<strong>localhost</strong>');
    expect(html).toContain(
      'Claude is identified by <strong>&lt;b&gt;claude.ai&lt;/b&gt;</strong>'
    );
  });

  describe('what to ask once connected', () => {
    const render = (clientName: string, redirectUri: string) =>
      renderConsentPage({
        actionPath: '/authorize',
        clientName,
        redirectUri,
        scopes: ['mcp'],
        csrf: 'x',
        fields: {},
      });

    it.each([
      ['Claude', 'https://claude.ai/api/mcp/auth_callback'],
      ['ChatGPT', 'https://chatgpt.com/connector_platform_oauth_redirect'],
      ['Claude Code', 'http://localhost:54321/callback'],
      ['Notes Helper', 'https://app.example.org/cb'],
    ])(
      'gives %s a first request that names 2anki, above the buttons',
      (clientName, redirectUri) => {
        const html = render(clientName, redirectUri);
        const hint = html.indexOf('class="consent-next"');
        expect(hint).toBeGreaterThan(-1);
        expect(html).toContain(
          'Once connected, paste your notes into a chat and ask:'
        );
        expect(html).toContain(
          '<q>Use 2anki to make Anki flashcards from these notes.</q>'
        );
        expect(hint).toBeLessThan(html.indexOf('<form'));
      }
    );
  });

  describe('design-system alignment', () => {
    const html = renderConsentPage({
      actionPath: '/authorize',
      clientName: 'Claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      clientHost: 'claude.ai',
      scopes: ['mcp'],
      csrf: 'x',
      fields: {},
    });

    it('uses an svg check rather than a ✓ glyph, still hidden from assistive tech', () => {
      expect(html).not.toContain('✓');
      expect(html).toContain('<svg class="consent-check" aria-hidden="true"');
      expect(html.match(/<svg class="consent-check"/g)).toHaveLength(4);
    });

    it('renders exactly one reassure block, below the buttons', () => {
      expect(html.match(/class="consent-reassure"/g)).toHaveLength(1);
      const at = html.indexOf('class="consent-reassure"');
      expect(at).toBeGreaterThan(html.indexOf('</form>'));
    });

    it.each([
      'Claude is identified by <strong>claude.ai</strong>',
      'New decks count toward your monthly card limit, the same as on the web.',
      'You can disconnect Claude anytime in your account settings.',
    ])('puts "%s" in the reassure block', (line) => {
      const block = html.slice(html.indexOf('class="consent-reassure"'));
      expect(block).toContain(line);
    });

    it('sets the dark page behind the dark card, as the web does', () => {
      const dark = html.slice(
        html.indexOf('@media (prefers-color-scheme: dark)')
      );
      expect(dark).toContain('body { background-color: #1f2937;');
      expect(dark).toContain('.consent-card { background-color: #111827;');
    });

    it('uses the short footer', () => {
      expect(html).toContain('<p class="consent-footer">2anki.net</p>');
      expect(html).not.toContain('Turn what you study');
    });

    it('uses the web design tokens and font stack', () => {
      expect(html).toContain('background-color: #f9fafb');
      expect(html).toContain("font-family: 'Inter'");
      expect(html).not.toContain('#f5f5f5');
      expect(html).not.toContain('#1a1a1a');
    });

    it('still escapes user-controlled strings in the reassure block', () => {
      const evil = renderConsentPage({
        actionPath: '/authorize',
        clientName: '<img src=x onerror=1>',
        redirectUri: 'https://claude.ai/cb',
        clientHost: '<script>1</script>',
        scopes: ['mcp'],
        csrf: 'x',
        fields: {},
      });
      expect(evil).not.toContain('<img src=x');
      expect(evil).not.toContain('<script>1</script>');
      expect(evil).toContain('&lt;img src=x onerror=1&gt;');
      expect(evil).toContain(
        'is identified by <strong>&lt;script&gt;1&lt;/script&gt;</strong>.'
      );
    });

    describe('for a registered client', () => {
      const registered = renderConsentPage({
        actionPath: '/authorize',
        clientName: 'Claude',
        redirectUri: 'https://claude.ai/api/mcp/auth_callback',
        scopes: ['mcp'],
        csrf: 'x',
        fields: {},
      });

      it('renders one reassure block after the buttons', () => {
        expect(registered.match(/class="consent-reassure"/g)).toHaveLength(1);
        expect(registered.indexOf('class="consent-reassure"')).toBeGreaterThan(
          registered.indexOf('</form>')
        );
      });

      it.each([
        'New decks count toward your monthly card limit, the same as on the web.',
        'You can disconnect Claude anytime in your account settings.',
      ])('keeps "%s" in the reassure block', (line) => {
        const block = registered.slice(
          registered.indexOf('class="consent-reassure"')
        );
        expect(block).toContain(line);
      });
    });
  });

  it('omits the client host line for registered clients', () => {
    const html = renderConsentPage({
      actionPath: '/authorize',
      clientName: 'Claude',
      redirectUri: 'https://claude.ai/api/mcp/auth_callback',
      scopes: ['mcp'],
      csrf: 'x',
      fields: {},
    });
    expect(html).not.toContain('is identified by');
  });

  it.each(['toString', 'constructor', '__proto__', 'hasOwnProperty'])(
    'shows the fallback line for a client asking for the scope %s',
    (scope) => {
      const html = renderConsentPage({
        actionPath: '/authorize',
        clientName: 'Claude',
        redirectUri: 'https://claude.ai/api/mcp/auth_callback',
        scopes: [scope],
        csrf: 'csrf',
        fields: {},
      });

      expect(html).toContain('Access your 2anki decks and conversions');
      expect(html).not.toContain('native code');
    }
  );
});
