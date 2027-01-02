// Placeholders for what React paints over the prerendered page. The sizes mirror
// LandingPage.module.css, ConvertHubPage.module.css, DocsPage.module.css,
// PricingPage.module.css, AnswersPage.module.css, shared.module.css and the
// navigation bar, so the heading does not move when the app mounts. CSS module
// class names are hashed at build time, hence the separate pre- classes.
const NAV_CSS =
  '.pre-nav{box-sizing:border-box;height:45px;background:var(--color-bg-primary);border-bottom:1px solid var(--color-border-light)}' +
  '@media(min-width:1024px){.pre-nav{height:46px}}';

const HERO_CSS =
  '.pre-page{background:var(--color-bg-primary)}' +
  '.pre-hero{padding:4rem 2rem 4.5rem;border-bottom:1px solid var(--color-border)}' +
  '.pre-hero-tool{padding-top:2.5rem;padding-bottom:3rem}' +
  '.pre-grid{max-width:1120px;margin:0 auto;display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:3rem 4rem;align-items:start}' +
  '.pre-grid>div{min-width:0}' +
  '.pre-title{font-family:var(--font-display);font-size:3.5rem;font-weight:var(--font-semibold);letter-spacing:-0.02em;line-height:1.08;margin:0 0 1rem;max-width:14em;color:var(--color-text-primary)}' +
  '.pre-subhead{font-size:1.125rem;color:var(--color-text-secondary);margin:0 0 2rem;line-height:1.5;max-width:38em}' +
  '.pre-hero-tool .pre-subhead{margin-bottom:1.25rem}' +
  '.pre-gallery{height:21px;margin:-1rem 0 1.5rem}' +
  '.pre-ai{height:49px;margin-bottom:12px}' +
  'html[data-auth="1"] .pre-ai{display:none}' +
  '.pre-upload{box-sizing:border-box;height:370px;border:2px dashed var(--color-border);border-radius:var(--radius-lg)}' +
  '.pre-cta{height:5rem}' +
  '@media(max-width:1023px){.pre-upload{height:412px}}' +
  '@media(max-width:899px){.pre-grid{grid-template-columns:minmax(0,1fr)}.pre-title{font-size:2.5rem}.pre-upload{height:370px}}' +
  '@media(max-width:639px){.pre-hero{padding:2rem 1.5rem 2.5rem}.pre-title{font-size:1.875rem;line-height:1.15}.pre-subhead{font-size:var(--text-base);margin-bottom:1.5rem}}' +
  '@media(max-width:520px){.pre-ai{height:67px}.pre-upload{height:393px}}';

const HUB_CSS =
  '.pre-hub{background:var(--color-bg-primary);max-width:820px;margin:0 auto;padding:0 1.5rem}' +
  '.pre-hub-hero{padding:4rem 0 2.5rem}' +
  '.pre-hub-title{font-size:clamp(2.25rem,6vw,3.25rem);font-weight:var(--font-bold);letter-spacing:var(--tracking-tight);line-height:1.1;color:var(--color-text-primary);margin:0 0 1rem;max-width:16ch}' +
  '.pre-hub-subhead{font-size:var(--text-lg);color:var(--color-text-secondary);line-height:var(--leading-relaxed);margin:0;max-width:48ch}' +
  '@media(max-width:639px){.pre-hub{padding:0 1rem}.pre-hub-hero{padding:2.5rem 0 2rem}}';

const DOCS_CSS =
  '.pre-docs{display:grid;grid-template-columns:minmax(0,1fr);gap:1rem;max-width:1200px;padding:1.25rem 1rem 3rem;align-items:start}' +
  '.pre-docs-search{height:33px;margin-bottom:1rem;border:1px solid var(--color-border);border-radius:var(--radius-md);box-sizing:border-box}' +
  '.pre-docs-side{display:none}' +
  '.docs-prerender{min-width:0;max-width:760px;overflow-wrap:break-word;line-height:1.5}' +
  '.pre-docs-header{margin-bottom:2rem;padding-bottom:1.25rem;border-bottom:1px solid var(--color-border-light)}' +
  '.pre-docs-title{font-size:var(--text-4xl);font-weight:var(--font-bold);line-height:var(--leading-tight);letter-spacing:var(--tracking-tight);margin:0 0 .5rem}' +
  '.pre-docs-home-title{font-size:var(--text-3xl);font-weight:var(--font-bold);letter-spacing:var(--tracking-tight);margin:0 0 .5rem}' +
  '.pre-docs-lead{font-size:var(--text-lg);color:var(--color-text-secondary);margin:0}' +
  '.pre-docs-home-title+.pre-docs-lead{max-width:60ch}' +
  '@media(min-width:640px){.pre-docs{grid-template-columns:200px minmax(0,1fr);gap:2rem}.pre-docs-search{display:none}.pre-docs-side{display:block}}' +
  '@media(min-width:901px){.pre-docs{grid-template-columns:240px minmax(0,1fr);gap:3rem;padding:2rem 1.5rem 4rem}.pre-docs-home-title{font-size:var(--text-4xl)}}';

const PRICING_CSS =
  '.pre-pricing{box-sizing:border-box;max-width:1120px;margin:0 auto;padding:4rem 2rem 6rem}' +
  '.pre-pricing-title{font-family:var(--font-display);font-size:clamp(2.5rem,5vw,3.5rem);font-weight:500;letter-spacing:-0.02em;line-height:1.1;color:var(--color-text-primary);max-width:780px;margin:0 0 1rem;text-wrap:balance}' +
  '@media(max-width:900px){.pre-pricing{padding:2.5rem 1rem 4rem}.pre-pricing-title{font-size:2.5rem}}';

const ANSWER_CSS =
  '.pre-answer{max-width:720px;margin:0 auto;padding:3rem 1.5rem 5rem}' +
  '.pre-answer-title{font-size:2rem;font-weight:600;line-height:1.2;color:var(--color-text-primary);margin:0 0 1rem}' +
  '.pre-answer-intro{font-size:1.125rem;color:var(--color-text-secondary);line-height:1.6;margin:0 0 2.5rem}';

const SHARED_PAGE_CSS =
  '.pre-shared{max-width:1200px;margin:0 auto;padding:3rem 1.5rem}' +
  '.pre-shared-title{font-size:var(--text-3xl);font-weight:var(--font-semibold);letter-spacing:var(--tracking-tight);color:var(--color-text-primary);margin:0 0 .5rem}' +
  '.pre-shared-intro{font-size:var(--text-sm);color:var(--color-text-secondary);line-height:var(--leading-normal);margin:0}' +
  '@media(max-width:768px){.pre-shared{padding:2rem 1rem}}';

// The page inside is the real HomePage, rendered at build time. Its links and
// FAQ work before the app mounts. Its controls do not, so the build marks them
// inert (makeControlsInert), which keeps out the mouse, the keyboard and screen
// readers. The pointer-events rule only covers browsers without inert, where it
// stops the mouse and not the keyboard.
const HOME_CSS =
  'html[data-home-prerender="off"] .pre-home{display:none}' +
  '.pre-home [inert]{pointer-events:none}';

export const NAV_PLACEHOLDER = '<div class="pre-nav"></div>';

const styleTag = (css: string): string => `<style>${NAV_CSS}${css}</style>`;

export const HERO_STYLE_TAG = styleTag(HERO_CSS);
export const HUB_STYLE_TAG = styleTag(HUB_CSS);
export const DOCS_STYLE_TAG = styleTag(DOCS_CSS);
export const PRICING_STYLE_TAG = styleTag(PRICING_CSS);
export const ANSWER_STYLE_TAG = styleTag(ANSWER_CSS);
export const SHARED_PAGE_STYLE_TAG = styleTag(SHARED_PAGE_CSS);
export const HOME_STYLE_TAG = styleTag(HOME_CSS);
