# Held decks and claims

When a conversion goes over what the visitor may take, 2anki keeps the source (a "held deck") so the full deck can be claimed after signing up or paying. Claims also cover purchases made before an account existed (subscription and pass claim links).

## Sub-features

Held decks live in the `held_decks` table (`src/data_layer/HeldDeckRepository.ts`), source files in storage under `held/<uuid>`. Kinds:

- **signup hold**: signed-out upload over 21 cards, keyed by the `anon_id` cookie (`holdDeckForSignup` in `src/services/UploadService.ts`).
- **plan hold**: signed-in free user cut at the monthly limit, keyed `plan:<owner>` (`holdDeckForPlan`; `planHoldKey` in `src/usecases/uploads/ClaimHeldDeckUseCase.ts`).
- **preview hold**: `preview:` key, the AI preview source.
- **connector hold**: `source: 'mcp'`, kept 7 days (`holdConnectorDeckForPlan`, `PLAN_HOLD_TTL_MS`).

Claim endpoints (`src/routes/UploadRouter.ts`):

- `GET /api/upload/claim`: 204 nothing held, 200 with a summary.
- `POST /api/upload/claim`: 200 `{downloadKey, cardCount, kind, cardsHeldBack, …}`; 404 `no_held_deck`, 410 `held_deck_expired`, 409 monthly limit (`src/controllers/Upload/ClaimHeldDeckController.ts`).
- `POST /api/upload/claim/recovery`, and `POST /api/upload/claim/pass` (signed out, `X-Pass-Token`).

Purchase claims (`src/routes/SubscriptionClaimRouter.ts`, all auth): `POST /api/subscriptions/claim`, `POST /api/subscriptions/claim/confirm`, `POST /api/passes/claim/confirm`.

## How to get to it (user POV)

- Upload over the cap: the upload panel switches to its `heldForSignup` state (server answers JSON `{kind: 'held', …}`); after signing up, `HeldDeckClaimRedirect` (`web/src/components/HeldDeckClaimRedirect/HeldDeckClaimRedirect.tsx`, mounted in `web/src/App.tsx`) calls `GET /api/upload/claim` once per session (sessionStorage `held_deck_redirect_checked`) and sends the visitor to `/upload`, where `UploadForm` posts the claim. It skips `/upload` itself and `/ankify/setup?checkout=success`.
- Connector: the plans link carries `held_until`; `/pricing` shows "…is saved on your 2anki account until {{date}}…" (`pricing.connectorHeldIntro`).
- Purchase claim: an emailed link to `/account/claim?token=…` (or `&kind=pass`) confirms it (`AccountClaimPage.tsx`, strings `claim.*` in `accountx.json`: "Subscription claimed.", "Pass claimed.", "Invalid or expired link.", "Link already used.", "Go to account"). The Account page's `ClaimSubscription` starts a subscription claim.

## Driving it with Playwright

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke '/pricing/?ref=mcp&held_until=2026-12-31'   # connector held intro, signed out
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /account/claim                           # signed out: /login?redirect=…
```

A full signup hold needs a signed-out upload above 21 cards plus working storage. `web/tests/pricing-connector-held.spec.ts` covers the held pricing copy with a mocked API.

## Who reaches it

| Population | What happens | Decided in |
| --- | --- | --- |
| signed-out | Signup hold on a single eligible file over 21 cards; claim needs an account, or `POST /api/upload/claim/pass` with an anonymous pass. Held-intro pass click goes to login first. | `UploadService.ts`, `UploadRouter.ts`, `PricingPage.tsx` |
| expired cookie | `HeldDeckClaimRedirect` runs only for `isLoggedIn`; a stale cookie reads as signed out, so no redirect fires. | `web/src/App.tsx`, `getUserFrom` |
| free | Claims a signup hold; in the pass-first arm a free signup claim is capped at the 21-card preview. Plan holds are not claimable while free. | `ClaimHeldDeckUseCase` (`holdKeys`) |
| free over the limit | Plan hold created when a single eligible file is cut (`holdDeckForPlan` runs when `signedInMonthlyPartial` and cards were held back, `UploadService.ts:3071`); claim answers 409. | `UploadService.ts`, `ClaimHeldDeckController` |
| throwaway email, not paying | While the deck cap binds (21 or more cards left this month, `CheckMonthlyCardLimitUseCase.ts:22-23`), a deck cut at it also sets `signedInMonthlyPartial`, so the rest becomes a plan hold too (`UploadService.ts:2745` then `:3071`); claiming it needs a plan. Below 21 left the free-over-the-limit rules apply: a cut and a plan hold for `control`/`off`, a refusal and no hold for the `wall` arm. | `cardAllowanceFor`, `UploadService.ts` |
| unproven email-matched subscriber / bought credit pack / AI-credit gift | Not paying, so `holdKeys` adds no plan key: plan holds stay unclaimable. | `holdKeys` in `ClaimHeldDeckUseCase.ts`, `isPaying` in `ClaimHeldDeckController.ts` |
| paying / pass holder | Claims plan holds, at most 5 per claim (`MAX_PLAN_HOLDS`). A pass token on any signed-in request is claimed through `X-Pass-Claim` / `X-Pass-Token`. Auto Sync counts only through the subscriber rule (row on `linked_email` or a proven `email`). | `ClaimHeldDeckUseCase`, `configureUserLocal.ts`, `getIsSubscriber` |
| comp `ankify_access` only | Treated as free for plan holds. | `configureUserLocal.ts` |
| flags | `limit_wall_pass_first` arm is stored on held rows and read at claim. `signed_in_wall_split` (flag off by default): `resolveSignedInWallArm` hashes the account id (sha256 of `signed-in-wall:<id>`, first byte even = `wall`, odd = `control`; `src/lib/upload/signedInWallArm.ts:28`). In the `wall` arm a free web upload over the limit is refused and redirected to `/limit?kind=card_count` instead of being cut (`UploadService.ts:2752-2756`, `:2021`), so no plan hold is made (`:3071`); `control` and `off` get the cut deck and a plan hold. The arm is `off` for paying accounts, MCP, the native app and Word files that can be asked about their layout (`signedInWallArm` in `UploadService.ts:2574-2593`), and while a throwaway deck cap binds. | `src/lib/upload/passFirstArm.ts`, `UploadRouter.ts`, `src/lib/upload/signedInWallArm.ts` |
| MCP | Connector holds, claimed on the web after purchase. A single text source is held as its file and goes back through the upload pipeline at claim. A `create_deck` with subdecks is held as a card list: a plan hold saved by the connector (`source = 'mcp'`) under the card-list filename is built with the create_deck builder, so its subdecks come back as asked (`isConnectorCardList` then `convertHeldCardListForOwner` in `ClaimHeldDeckUseCase.ts`); any other hold uses the upload pipeline whatever its filename. | `McpToolsService.ts` (`holdOverLimitDeck`, `subdeckDeckOverLimit`), `ClaimHeldDeckUseCase.ts`, `src/services/mcp/subdeckCardList.ts` |
| iOS | The iOS claim path is `POST /api/iap/redeem` (`{jws, product_id}`, allowed origin plus auth): `RedeemAppleTransactionUseCase` turns a pass or subscription into a `user_pass` row and a credit product into an Apple credit grant on the signed-in account, after which that account can claim plan holds like any pass holder. `ClaimHeldDeckUseCase` has no app-specific branch. | `src/routes/IapRouter.ts`, `src/usecases/iap/RedeemAppleTransactionUseCase.ts` |

## Gotchas

- Holds write the source to storage; local `.env` has placeholder `SPACES_*` values, so a signup hold fails locally and the visitor gets the `/limit?kind=anonymous` redirect instead. UNVERIFIED by a run.
- Claim emails are not sent locally: without `SENDGRID_API_KEY` the email service only logs.
- `HeldDeckClaimRedirect` checks once per browser session; clear sessionStorage between runs.
- Nothing here was driven past the smoke pages above.
