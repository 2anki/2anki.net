# Spec: choose the AI provider that writes your cards

### Trio synthesis
- PM: let privacy-minded AI users pick the company that reads their notes; judge each provider at T+30 on billable use and deck feedback, never on the picker event alone.
- Designer: one radio group on /account after the cookie settings, hidden when only Anthropic is available; the upload consent line names the provider the server will use.
- Engineer: carve a `CardModelProvider` interface out of the Anthropic calls with no behaviour change, then one PR per provider behind its own `feature_flags` row; credits are already priced in USD cost, so parity is a pricing-table entry, not a plan change.
- Agreement: Anthropic stays the default; one provider at a time; an offline quality check gates each one; consent rules unchanged.
- Conflict: the designer's draft fell back to Claude when a chosen provider is switched off; the PM and engineer refuse instead, because a silent fallback sends the file to the company the user chose to avoid. Resolved as refuse; Alexander confirmed it on 2027-01-01.
- Resulting plan: interface refactor first, then OpenAI, Gemini and Mistral, each shipped dark and flipped by Alexander after its quality check passes.

### Outcome
Share of AI users whose cards come from a provider they chose. Read from `ai_usage_recorded` (one row = one model call, not a user or a card): distinct `userId` with a billable non-Anthropic row over distinct `userId` with any billable row, per 30 days. Guardrails per provider: AI conversion success and `deck_feedback_tapped` happy share no lower than Anthropic's. Keep threshold (decided 2027-01-01, the recommended one): a provider stays when at least 10 distinct signed-in users have a billable `ai_usage_recorded` row with its `provider` in the 30 days after its flag flips, and both guardrails hold. Reachable population: signed-in users with any billable `ai_usage_recorded` row in that window while the flag was on, because they could open the picker (`count(distinct userId)` over billable rows between the flip and T+30). Pass holders and the no-account preview are outside it. Power check: the rule has no support- or email-volume condition, so none is needed. Passive use: the verdict reads billable usage rows, which keep coming from a saved choice; `ai_provider_selected` fires only on change, so it is reported but never decides.

### Goal alignment
None of simpler, faster or more beautiful directly. It earns its place because a user who distrusts one vendor stops using AI cards; a provider they trust keeps them creating decks on 2anki. A cheaper model also spends fewer credits per card.

### Problem
A paid user studying law reads the news about Anthropic and asks whether her notes can go anywhere else. Today the answer is no: every AI card (`src/lib/claude/ClaudeService.ts`, `CONVERSION_MODEL = 'claude-sonnet-5'`) is written by Anthropic, and `@anthropic-ai/sdk` is the only AI SDK. She pastes notes into another chatbot by hand and imports a CSV.

### Riskiest assumption
The other providers write cards as good as Claude Sonnet 5 under the same prompt and the same JSON-array text contract. If not, switchers get worse decks and blame 2anki.

### Smallest test
Before any UI: run the synthetic quality check (below) against each provider's API offline. Then ship OpenAI alone behind its flag and read its switch rate and feedback before building Gemini.

### What this removes
The single-vendor answer in support replies and on the privacy page. Not building: a choice per upload, model versions in the picker, bring-your-own key.

### Primary action
Choose which company's AI writes my cards, once, on /account.

### Default behavior
Anthropic for everyone who never opens the picker: `users.ai_provider` is `NULL` and resolves to Anthropic, so existing users, pass holders, the no-account AI preview, MCP and the iOS/Mac app see no change. A chosen provider that is unavailable is refused, never replaced (Open question 3).

### Surface vocabulary
`/account`, beside `CookieSettings`, reusing `pickerStyles.labeledRow` from the language picker. The upload consent line in `AiChoice` (`web/src/components/AiChoice/AiChoice.tsx`) names the provider.

### Scope
**In.** The card-writing paths a signed-in account's uploads and Notion conversions reach: text chunks (`generateDeckInfo`, via `UploadService` and `PrepareDeck`), PDF page vision (`generateDeckInfoFromPdfImages.ts`) and image/document conversion (`infrastracture/adapters/fileConversion/claudeFileConversion.ts`).

- **Setting.** Migration adds nullable `users.ai_provider text` with a CHECK on `anthropic | openai | gemini | mistral`; `NULL` means Anthropic, so there is no backfill. kanel regenerates `src/data_layer/public/Users.ts` in the same PR. Layers: route `PUT /api/users/ai-provider` → controller → use case (validates the provider is available) → `UsersRepository`. The session payload gains `aiProviders: { selected, available[] }`.
- **Who picks:** every signed-in AI user: free, gift-credit and paid (decided 2027-01-01).
- **Callers.** The iOS/Mac app calls `/api/upload` with `claudeAIFlashcards`, `/api/chat/*` and `/api/ai/credits` (read in `Laer-Smart/2anki.app` `APIClient.swift`); it sends no provider and shows no Claude-branded copy, so it inherits the account's setting with no app change. MCP converts under the owner's account and does the same. Pass holders have no `users` row and stay on Anthropic.

**Provider interface.** Extract `CardModelProvider` from the Anthropic calls, one implementation per provider under `src/lib/claude/providers/`:

| Provider-specific (in the provider) | Shared (unchanged, above the provider) |
| --- | --- |
| Client, key, model id and price entry | `SYSTEM_PROMPT`, `PROMPT_VERSION`, card-style and size fragments |
| Request shape: system prompt and user parts; Anthropic's `cache_control` and `effort: 'low'` stay inside the Anthropic provider | `CHUNK_SIZE`, `chunkHtmlByDetails`, truncation halving, top-up |
| Text, image and PDF input encoding; a provider without native PDF input gets page images | `extractJsonArray`, `parseDeckResponse`, salvage, `dedupeIdenticalCards` |
| Streaming and the progress pulse | `withAiBudget` credit holds, spend guard, reservations |
| Stop reason mapped to `end`, `max_tokens` or `refusal` | `aiFileFailure` reasons and user messages |
| Usage normalized to input, output, cache read, cache write and reasoning tokens | `recordClaudeUsage` (gains a `provider` prop), result cache (keyed on model already) |
| `isTransient(err)` for one retry (today keyed on Anthropic error class names) | Cancel: the job is read between calls (`conversionCancel.ts`), not mid-stream |
| Vision token estimate for holds (`countVisionTokens.ts` is Anthropic's formula) | |

Structured output stays a JSON array in plain text, so parsing stays shared; JSON mode or tool use per provider is a later change. A generic multi-provider SDK or a router service was considered and rejected: the router adds a subprocessor, which defeats the privacy point, and rewriting the Anthropic path onto an abstraction risks the no-change refactor.

**Card-quality parity.** `scripts/ai-provider-quality.ts`, run by hand (never in CI, never on user data), sends about 12 synthetic fixtures through Anthropic and the candidate with the same prompt: prose notes, a table, a list (one cloze note), heading-driven, field mapping, each card size, media references, a PDF page image, non-English text, LaTeX math, and an image-only document. The candidate passes when, over three runs: every fixture parses with no repair; the existing contract tests (heading-driven, field mapping, card size, cloze, media) pass on its recorded outputs, which become its wire fixtures; card count is within 0.75 to 1.25 of Anthropic's; median chunk latency is at most 1.5 times Anthropic's; and a scored rubric, run by an agent on the two decks with the provider names hidden, rates it at parity with Anthropic or better (decided 2027-01-01). The rubric scores each deck on faithfulness to the source, one fact per card, a clear question, and a correct card type, and the script records the per-fixture scores in the PR body.

**Cost envelope** (per provider PR, per `.claude/docs/prod-ops.md` "Model swaps"). Credits are USD cost (`CREDIT_UNIT_USD = 0.01`, `pricing.ts`), so a user spends what the call cost; no plan, price or allowance changes. Each PR:
- Adds its model to `MODEL_PRICES`, cited from the provider's price page, with its own cache-read and cache-write rates. `CACHE_READ_DISCOUNT` and `CACHE_WRITE_PREMIUM` are Anthropic's. A test fails if any provider model resolves to `FALLBACK_PRICING`, which would bill at $3/$15 silently.
- Sets the output ceiling under the model's limit. `CHUNK_MAX_TOKENS = 32768` was tuned to Sonnet 5, and reasoning tokens spend from it on OpenAI reasoning and Gemini thinking models, so it sets the lowest reasoning setting, as `effort: 'low'` does.
- Re-reads every loop that bills again: the transient retry (`MAX_CHUNK_API_ATTEMPTS = 2`), truncation halves, floor top-up and per-page PDF calls. It also states the worst-case cost of one document, with the arithmetic, and checks `RESERVED_CREDITS_PER_INFLIGHT_CALL = 10` against the worst single call.
- Gets day-1 and day-2 spend reads (`ai_usage_recorded` cost per day, ceiling-hit rate, per-user split) as dated `Laer-Smart/follow-ups` items, dated from the flag flip, since spend starts there.

**Privacy copy.** From the pages read on 2027-01-01, rechecked in each provider PR:

| Provider | Training on API data | Retention | Location | Source |
| --- | --- | --- | --- | --- |
| Anthropic | No by default | Deleted within 30 days; up to 2 years if flagged | No region named in the DPA | privacy.claude.com articles 7996868 and 7996866; anthropic.com/legal/data-processing-addendum |
| OpenAI | No by default | Abuse logs up to 30 days; zero retention needs sales approval | EU region per project (`eu.api.openai.com`); default UNVERIFIED | developers.openai.com/api/docs/guides/your-data and /data-residency |
| Gemini (paid tier only) | No on the paid tier; the unpaid tier trains and may be read by humans | Logged "for a limited period"; no zero retention on this API | Any country | aistudio.google.com/docs/terms and /docs/zdr |
| Mistral | UNVERIFIED for the API; Labs and preview models may train | UNVERIFIED | EU company; EU hosting for our account UNVERIFIED | legal.mistral.ai/terms/commercial-terms-of-service and /data-processing-addendum |

The Gemini key must sit on a Cloud Billing project: the unpaid tier may not serve EEA, Swiss or UK users and trains on their data. Mistral's EU hosting line ships only once confirmed, and its PR uses no Labs or preview model. The privacy policy and DPA list a provider before its flag flips, so each provider PR updates the privacy policy page (decided 2027-01-01).

**Secrets and flags.** Keys only Alexander holds: `OPENAI_API_KEY`, `GEMINI_API_KEY` and `MISTRAL_API_KEY` (`ANTHROPIC_API_KEY` exists), documented in `src/env.example`. A provider is available only when its `feature_flags` row (`ai_provider_openai`, `ai_provider_gemini`, `ai_provider_mistral`, seeded `false` by migration) is true and its key is non-empty. Otherwise it is missing from `available[]`, never shown disabled. Model ids are code constants: no `*_MODEL` env var, unlike `CLAUDE_FILE_CONVERSION_MODEL`, and no other env toggle.

**Consent unchanged.** AI never runs on a file automatically, there is no AI preview before consent, and the manual AI checkbox stays. The consent line names the provider the server resolved, not a value the browser saved.

### User story
As a privacy-minded AI user, I want to pick the company that processes my notes, so that I keep making AI cards on 2anki.

### Acceptance criteria
- [ ] With no row set, every AI path calls Anthropic with the same request as before (wire tests unchanged).
- [ ] `/account` shows "AI provider" only when two or more providers are available; picking one saves at once: "Saved. {{provider}} writes your AI cards from now on."
- [ ] Options: "Claude (Anthropic)", "OpenAI", "Gemini (Google)", "Mistral", each with the privacy line from the table; copy passes VOICE.md, in all 12 locales (`.claude/docs/i18n.md`).
- [ ] The consent line reads "{{provider}} reads the text in your file to write the cards." with the server-resolved name and a "Change" link.
- [ ] A chosen provider that became unavailable makes no model call to any provider and charges nothing; the upload says so and links to /account.
- [ ] `ai_usage_recorded` carries `provider`; `ai_provider_selected` fires on change (in `web/src/lib/analytics/events.ts` and `src/types/AnalyticsEvents.ts`).
- [ ] Chat, chat tagging, AI note types and the no-account preview stay on Anthropic, and their copy keeps naming Anthropic.

### Open questions
1. Who may pick: every AI user, free, gift-credit and paid (decided 2027-01-01).
2. The picker shows the company and where data is processed, not a cost per card (default taken 2027-01-01).
3. Chosen provider down or switched off: refuse, make no call and charge nothing. Never fall back to Anthropic (decided 2027-01-01).
4. The privacy policy and DPA list each provider before its flip; each provider PR updates the page (decided 2027-01-01).
5. Keep threshold: 10 distinct billable users per provider at T+30 (Outcome). Quality judge: an agent-run scored rubric, parity or better (Card-quality parity).

Surface lifecycle: each provider gets a T+30 keep-or-remove item in `Laer-Smart/follow-ups` at its flip, judged on billable `ai_usage_recorded` rows (which see passive use) over accounts that could reach the picker with that flag on.

### Out of scope
Chat, tagging, AI note types and the no-account preview on other providers; a choice per upload; pass holders choosing (no account row); JSON mode or tool use; bring-your-own key; any price or plan change.

## Implementation checklist (separate PRs, in order)
1. `refactor:` extract `CardModelProvider` and the Anthropic provider; usage gains `provider`. No behaviour change, proven by the existing `ClaudeService.*`, `generateDeckInfoFromPdfImages` and `claudeFileConversion` tests staying green unedited.
2. `feat:` migration for `users.ai_provider`, the three flag rows (false) and kanel output; route, use case and session field; /account picker and consent line; `ai_provider_selected`. With only Anthropic available, nothing renders.
3. `chore:` the quality-check script and synthetic fixtures.
4. `feat:` OpenAI provider: quality result and cost envelope in the body, `OPENAI_API_KEY` in `src/env.example`, the privacy policy page names OpenAI, a T+30 item and spend reads at flip.
5. `feat:` Gemini provider, same shape, after OpenAI's T+30 read.
6. `feat:` Mistral provider, same shape, with EU hosting and training terms confirmed first.
