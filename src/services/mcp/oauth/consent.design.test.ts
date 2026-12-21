import { renderConsentPage } from './consent';

function render(clientHost?: string, clientName = 'Claude'): string {
  return renderConsentPage({
    actionPath: '/authorize',
    clientName,
    redirectUri: 'https://claude.ai/api/mcp/auth_callback',
    clientHost,
    scopes: ['mcp'],
    csrf: 'x',
    fields: {},
  });
}

describe('consent page design tokens', () => {
  it('sets the dark page behind the dark card, as the web does', () => {
    const html = render('claude.ai');
    const dark = html.slice(
      html.indexOf('@media (prefers-color-scheme: dark)')
    );
    expect(dark).toContain('body { background-color: #1f2937;');
    expect(dark).toContain('.consent-card { background-color: #111827;');
  });
});

describe('consent reassure block for a registered client', () => {
  const html = render(undefined);
  const at = html.indexOf('class="consent-reassure"');

  it('renders one block after the buttons', () => {
    expect(html.match(/class="consent-reassure"/g)).toHaveLength(1);
    expect(at).toBeGreaterThan(html.indexOf('</form>'));
  });

  it('keeps the card-limit and disconnect lines without a host line', () => {
    const block = html.slice(at);
    expect(block).toContain(
      'New decks count toward your monthly card limit, the same as on the web.'
    );
    expect(block).toContain(
      'You can disconnect Claude anytime in your account settings.'
    );
    expect(block).not.toContain('is identified by');
  });
});

describe('consent client host escaping', () => {
  it('renders a markup host as escaped text', () => {
    const html = render('<script>1</script>');
    expect(html).toContain(
      'is identified by <strong>&lt;script&gt;1&lt;/script&gt;</strong>.'
    );
  });
});
