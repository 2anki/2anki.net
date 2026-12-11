# 2anki feature map

One file per user-facing feature: what it is, how a user reaches it, how to drive it with the verify-2anki helpers, who can reach it, and what bites. Read the feature's **Who reaches it** before writing or checking a PR's `## Who else this reaches` section.

Facts come from code: `web/src/App.tsx` for web routes, `src/routes/` for the API. Each claim names a file and symbol. Line numbers drift, so search for the symbol. Anything marked UNVERIFIED was read in code but never driven.

`src/routes/featureMap.parity.test.ts` fails when a route in `web/src/App.tsx` is neither in the table below nor under "Not mapped", when a listed route no longer exists, or when a feature file loses a required section.

| Feature | Web routes | File |
| --- | --- | --- |
| Upload and convert | `/` `/upload` `/convert` `/convert/:slug` `/notion-to-anki` `/notion-zu-anki` `/pdf-zu-anki` `/powerpoint-zu-anki` `/anki-to-notion` `/quizlet-to-anki` `/markdown-to-anki` `/pdf-to-anki` `/usmle-anki` `/nursing-flashcards` `/step1-anki` `/nclex-anki` `/mcat-anki` `/anki-for-japanese` `/anki-from-medical-lecture-slides` `/powerpoint-to-anki` `/goodnotes-to-anki` `/ai-flashcard-generator` `/answers/:slug` | [upload-and-convert.md](./upload-and-convert.md) |
| Notion conversion | `/notion` `/search` `/import` `/preview/:id` `/preview/database/:id` `/rules/:id` `/card-options` `/settings/card-options` | [notion-conversion.md](./notion-conversion.md) |
| MCP connector (Claude, ChatGPT) | none (server POST /mcp; the plans link lands on /pricing with ref=mcp) | [mcp-connector.md](./mcp-connector.md) |
| Photo to deck | `/photo-to-deck` | [photo-to-deck.md](./photo-to-deck.md) |
| Limit wall and pricing | `/limit` `/pricing` | [limit-wall-and-pricing.md](./limit-wall-and-pricing.md) |
| Held decks and claims | `/account/claim` | [held-decks-and-claims.md](./held-decks-and-claims.md) |
| My decks | `/downloads` `/uploads` `/preview/apkg/:key` `/s/:token` | [my-decks.md](./my-decks.md) |
| Sign-up and login | `/login` `/register` `/auth/magic` `/forgot` `/users/r/:id` | [sign-up-and-login.md](./sign-up-and-login.md) |
| Ankify (Auto Sync) | `/ankify` `/ankify/setup` `/ankify/history` | [ankify.md](./ankify.md) |
| Mind maps | `/mindmaps` `/mindmaps/:id` | [mindmaps.md](./mindmaps.md) |
| Print and apkg to CSV | `/print` (apkg to CSV is the apkg-to-csv slug of /convert) | [print-and-apkg-to-csv.md](./print-and-apkg-to-csv.md) |
| Image occlusion | `/image-occlusion` | [image-occlusion.md](./image-occlusion.md) |

## Population axes: where the code decides them

Every feature file's **Who reaches it** uses these names.

| Population | Decided by |
| --- | --- |
| signed-out | No valid `token` cookie. `src/routes/middleware/configureUserLocal.ts` leaves `res.locals.owner` unset; the web's `RequireAuth` in `web/src/App.tsx` sends a `requireAuth(...)` route to `/login?redirect=<path>`. `GET /api/users/debug/locals` answers 200 with no `user.id` and an `anon_id`. |
| expired or stale cookie | `getUserFrom` in `src/services/AuthenticationService.ts` returns null without clearing the cookie, so the server treats the visitor as signed out while `sendIndex` (`src/controllers/IndexController/sendIndex.ts` with `src/lib/http/sessionHint.ts`) still stamps `<html data-auth="1">` on prerendered pages because a `token` cookie exists. |
| free | Signed in, `isPaying` false. |
| free over the limit | `MONTHLY_CARD_LIMIT` (100) in `src/usecases/users/CheckMonthlyCardLimitUseCase.ts`; signed-out and throwaway-email decks cap at `ANONYMOUS_CARD_CAP` (21) in the same file (`cardAllowanceFor`). |
| paying | `isPaying` in `src/lib/isPaying.ts` = `locals.patreon` or `locals.subscriber`. `configureUserLocal.ts` sets `subscriber` for any active `subscriptions` row (product not checked) or an active `user_pass`. |
| pass holder | Counts as paying. Signed in: active `user_pass` row (`configureUserLocal.ts`). Signed out: a valid `X-Pass-Token` header (`configureUserLocal.ts`), sent by the web after an anonymous pass purchase. |
| Auto Sync | `hasAnkifyAccess` in `src/lib/ankify/access.ts`: `patreon` (lifetime), `users.ankify_access` (comp), or an active subscription on `AUTO_SYNC_PRODUCT_ID`. Exposed to the web as `autoSyncActive` from `getLocals` in `src/controllers/UsersControllers.ts`. |
| comp `ankify_access` | Passes `hasAnkifyAccess` but is **not** copied into `res.locals`, so a comp-only user is free for `isPaying` gates (card limit, print, photo quota). |
| feature flags | `feature_flags` table read through `getFeatureFlag` (`src/lib/featureFlags/getFeatureFlag.ts`, 5 s cache). Flags: `thin_deck_ai_offer`, `signed_in_wall_split`, `limit_wall_pass_first`, `ai_credits_gift`, `native_card_limit`, `outbound_campaign_emails`. Only `thinDeckAiOffer` (plus `kiUI` false and `ops`) reaches the web in `features` from `getLocals`. |
| experiment arms | `signedInWallArmFor` (`src/lib/upload/signedInWallArm.ts`), the pass-first arm (`src/lib/upload/passFirstArm.ts`), the connector copy arm `connectorArmFor` (`src/lib/mcp/connectorLink.ts`, even user id = `b`), the pricing order variant (`web/src/lib/hooks/usePricingOrderVariant.ts`, `ref=mcp` = `mcp-day-first`). |
| Notion-connected vs uploaded file | Notion: a `notion_tokens` row for the owner, read by `src/routes/NotionRouter.ts` handlers; uploads go through `src/routes/UploadRouter.ts`. |
| web vs MCP vs iOS | Same use cases, told apart in `src/services/UploadService.ts` by `res.locals.mcp_auth` (set in `src/services/mcp/McpToolsService.ts`) and a persisted source of `app` (iOS). iOS also calls `POST /api/iap/redeem` (`src/routes/IapRouter.ts`), `GET /api/native/config` (`src/routes/NativeConfigRouter.ts`) and `POST /auth/apple/native` (`src/routes/UserRouter.ts`). |

## Not mapped

Routes the parity test accepts without a feature file, with the reason. Move a route up into the table when its feature gets a file.

- `/favorites` — starred decks list, low traffic; drive with `drive.mjs smoke` after signing in.
- `/chat` — chat assistant; needs `ANTHROPIC_API_KEY`, which costs money.
- `/debug` — diagnostics page, not a user feature.
- `/contact` — contact form; sends email.
- `/account` — account settings.
- `/settings` — renders the account page.
- `/account/email-change` — email change confirmation link target.
- `/delete-account` — destructive; never drive against shared data.
- `/ops` — owner-only ops console (`features.ops`), including its nested tabs.
- `/about` — static page.
- `/app` — native app marketing page.
- `/security` — static page.
- `/tokushoho` — legal page.
- `/status` — status page.
- `/whats-new` — changelog page.
- `/documentation` — docs index.
- `/documentation/*` — docs pages.
- `/templates` — card template gallery.
- `/templates/new` — template editor.
- `/templates/edit/:id` — template editor.
- `/notion-marketplace` — Notion marketplace listing page: a connect link and pass prices, no upload form.

Routes under /dev/ are dev-only previews gated on `import.meta.env.DEV`; the parity test skips them.
