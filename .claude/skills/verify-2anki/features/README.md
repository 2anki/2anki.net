# 2anki feature map

One file per user-facing feature: what it is, how a user reaches it, how to drive it with the verify-2anki helpers, who can reach it, and what bites. Builders read the feature's **Who reaches it** before writing a PR's `## Who else this reaches` section; the `/ship` reach reviewer compares against it after its own caller trace, never instead of it.

Facts come from code: `web/src/App.tsx` for web routes, `src/routes/` for the API. Each claim names a file and symbol. Line numbers drift, so search for the symbol. Anything marked UNVERIFIED was read in code but never driven.

`src/routes/featureMap.parity.test.ts` fails when a route in `web/src/App.tsx` is neither in the table below nor under "Not mapped", when a listed route no longer exists, when a `<Route path>` is not a double-quoted literal, or when a feature file loses a required section. A nested route counts as covered when it or a route it is nested in is listed, so list a child on its own when its reach differs from the parent's.

| Feature | Web routes | File |
| --- | --- | --- |
| Upload and convert | `/` `/upload` `/convert` `/convert/:slug` (photo-to-anki and screenshot-to-anki start Photo to deck) `/notion-to-anki` `/notion-zu-anki` `/pdf-zu-anki` `/powerpoint-zu-anki` `/anki-to-notion` `/quizlet-to-anki` `/markdown-to-anki` `/pdf-to-anki` `/usmle-anki` `/nursing-flashcards` `/step1-anki` `/nclex-anki` `/mcat-anki` `/anki-for-japanese` `/anki-from-medical-lecture-slides` `/powerpoint-to-anki` `/goodnotes-to-anki` `/ai-flashcard-generator` `/answers/:slug` (only 2 of 17 show the upload form; handwritten-notes-to-anki starts Photo to deck) | [upload-and-convert.md](./upload-and-convert.md) |
| Notion conversion | `/notion` `/search` `/import` `/preview/:id` `/preview/database/:id` `/rules/:id` `/card-options` `/settings/card-options` | [notion-conversion.md](./notion-conversion.md) |
| MCP connector (Claude, ChatGPT) | none (server POST /mcp; the plans link lands on /pricing with ref=mcp) | [mcp-connector.md](./mcp-connector.md) |
| Photo to deck | `/photo-to-deck` (entries: the photo-to-anki and screenshot-to-anki slugs of /convert, the handwritten-notes-to-anki slug of /answers) | [photo-to-deck.md](./photo-to-deck.md) |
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
| signed-out | No valid `token` cookie. `src/routes/middleware/configureUserLocal.ts` leaves `res.locals.owner` unset; the web's `RequireAuth` in `web/src/App.tsx` sends a `requireAuth(...)` route to `/login?redirect=<path>`. `GET /api/users/debug/locals` answers 200 with no `user.id` and a minted anon id. Uploads cap at `ANONYMOUS_CARD_CAP` (21): `cardLimit = ANONYMOUS_CARD_CAP` once `resolveHoldAnonId` returns an id (`src/services/UploadService.ts:2724`), else `AnonymousCardCapError` (`UploadService.ts:2893`). |
| expired or stale cookie | `getUserFrom` in `src/services/AuthenticationService.ts` returns null without clearing the cookie, so the server treats the visitor as signed out while `sendIndex` (`src/controllers/IndexController/sendIndex.ts` with `src/lib/http/sessionHint.ts`) still stamps `<html data-auth="1">` on prerendered pages because a `token` cookie exists. |
| free | Signed in, `isPaying` false. |
| free over the limit | `MONTHLY_CARD_LIMIT` (100) in `src/usecases/users/CheckMonthlyCardLimitUseCase.ts`. |
| throwaway email | `users.disposable_email`, read through `getCardUsage`. Not paying: `cardAllowanceFor` (`CheckMonthlyCardLimitUseCase.ts:20-29`) adds a 21-card per-deck cap (`deckCap`), applied to uploads at `UploadService.ts:2745` and to Notion jobs at `src/lib/storage/jobs/helpers/performConversion.ts:381`. The cap binds only while 21 or more cards are left this month (`CheckMonthlyCardLimitUseCase.ts:22-23`); below that `deckCap` is null and the ordinary free rules apply, wall split included (`UploadService.ts:2752-2753`), so a throwaway account in the `wall` arm is refused, not cut. Refused the AI-credit gift (`gift_disposable_email` in `src/data_layer/AiCreditGiftsRepository.ts`); no free photos unless bought credits cover them (`losesFreePhotos` in `PhotoToFlashcardsUseCase`); MCP free terms read it (`freeTermsFor` in `src/services/mcp/McpToolsService.ts`). |
| paying | `isPaying` in `src/lib/isPaying.ts` = `locals.patreon` or `locals.subscriber`. `subscriber` comes from `getIsSubscriber` (`src/services/AuthenticationService.ts:337-357`): an active `subscriptions` row on `linked_email`, or an active row on `email` only when `payerAddressIsProven` (`src/lib/subscriptions/payerAddressProof.ts`) holds; the product is not checked. Otherwise an active `user_pass` (`applyUserLocals` in `configureUserLocal.ts`). |
| unproven email-matched subscriber | An active `subscriptions` row matched only by `email`, on an unverified account that cannot prove the payer address: `getIsSubscriber` is false, so the account is **free** for every `isPaying` gate unless it holds a pass. `holdsUnprovenPlan` still reads the row for `semesterRenewalNeedsConfirmedEmail` (`configureUserLocal.ts`) and `RejectDuplicatePurchase`. |
| pass holder | Counts as paying. Signed in: active `user_pass` row, including passes and subscriptions bought in the iOS app (`POST /api/iap/redeem` → `RedeemAppleTransactionUseCase`). `planSource` is `apple` only for an `unlimited` pass whose id starts `apple:` (`isAppleSubscriptionPass`, `src/usecases/passes/isAppleSubscriptionPass.ts`); other iOS passes get `planSource` null. Signed out: a valid `X-Pass-Token` header, which the web sends only on upload (`UploadForm.tsx`), AI-preview resume and pass claim (`resumeAiPreview`, `POST /api/upload/claim/pass` in `web/src/lib/backend/Backend.ts`), so every other surface sees a signed-out pass holder as signed out. A pass token sent on a signed-in request is claimed onto the account (`claimPassForUser` in `configureUserLocal.ts`). |
| bought credit pack / AI-credit gift | AI credits, not a plan: `isPaying` stays false. Uploads read them in `creditsForUpload` (`UploadService.ts:1227`), which sets `res.locals.boughtCredits` / `aiGift`; Claude cards made on them are left out of the monthly count (`cardsCountedTowardMonth`). The gift runs behind the `ai_credits_gift` flag (`uploadAiGiftMode`, `GET /api/ai/gift`). iOS credit products land as Apple credit grants (`RedeemAppleTransactionUseCase`). |
| Auto Sync | `hasAnkifyAccess` in `src/lib/ankify/access.ts`: `patreon` (lifetime), `users.ankify_access` (comp), or an active subscription whose `stripe_product_id` equals the `AUTO_SYNC_PRODUCT_ID` env var (empty when unset, so locally no subscription qualifies). Exposed to the web as `autoSyncActive` from `getLocals` in `src/controllers/UsersControllers.ts`. For `isPaying` gates an Auto Sync subscriber is paying only through the subscriber rule above (linked or proven address). |
| comp `ankify_access` | Passes `hasAnkifyAccess` but is **not** copied into `res.locals`, so a comp-only user is free for `isPaying` gates (card limit, print, photo quota). |
| held-deck claim after sign-up | `HeldDeckClaimRedirect` (`web/src/components/HeldDeckClaimRedirect/HeldDeckClaimRedirect.tsx`) checks `GET /api/upload/claim` once per session for a signed-in visitor and sends them to `/upload`, which posts the claim; see held-decks-and-claims.md. |
| feature flags | `feature_flags` table read through `getFeatureFlag` (`src/lib/featureFlags/getFeatureFlag.ts`, 5 s cache). Flags: `thin_deck_ai_offer`, `signed_in_wall_split`, `limit_wall_pass_first`, `ai_credits_gift`, `native_card_limit`, `outbound_campaign_emails`. Only `thinDeckAiOffer` (plus `kiUI` false and `ops`) reaches the web in `features` from `getLocals`. |
| experiment arms | `signedInWallArmFor` (`src/lib/upload/signedInWallArm.ts`; forced `off` when a throwaway deck cap applies, `performConversion.ts:507`, which is only while 21 or more cards are left). The pass-first arm (`src/lib/upload/passFirstArm.ts`) reaches the web only in the held-deck upload response (`passFirstArm` in the body, `UploadService.ts:3701` and `:3764`), where `AnonymousPartialGate.tsx` renders `PassFirstGate`. `features.limitWallPassFirst` is absent from `getLocals` on purpose (#5467; `UsersControllers.test.ts` asserts it), so `/limit`, the signed-in walls and the anonymous redirect stay sign-up-first in both arms by design. The connector copy arm `connectorArmFor` (`src/lib/mcp/connectorLink.ts`, even user id = `b`). The pricing order variant (`web/src/lib/hooks/usePricingOrderVariant.ts`, `ref=mcp` = `mcp-day-first`). |
| Notion-connected vs uploaded file | Notion: a `notion_tokens` row for the owner, read by `src/routes/NotionRouter.ts` handlers; uploads go through `src/routes/UploadRouter.ts`. |
| web vs MCP vs iOS | Same use cases, told apart in `src/services/UploadService.ts` by `res.locals.mcp_auth` (set in `src/services/mcp/McpToolsService.ts`) and a persisted source of `app` (iOS). iOS also calls `POST /api/iap/redeem` (`src/routes/IapRouter.ts`; the iOS claim path: Apple purchases become `user_pass` rows or credit grants on the signed-in account), `GET /api/native/config` (`src/routes/NativeConfigRouter.ts`) and `POST /auth/apple/native` (`src/routes/UserRouter.ts`). |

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
