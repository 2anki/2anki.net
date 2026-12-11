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
node .claude/skills/verify-2anki/scripts/drive.mjs smoke '/pricing?ref=mcp&held_until=2026-12-31'   # connector held intro, signed out
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /account/claim                           # signed out: /login?redirect=…
```

A full signup hold needs a signed-out upload above 21 cards plus working storage. `web/tests/pricing-connector-held.spec.ts` covers the held pricing copy with a mocked API.

## Who reaches it

| Population | What happens | Decided in |
| --- | --- | --- |
| signed-out | Signup hold on a single eligible file over 21 cards; claim needs an account, or `POST /api/upload/claim/pass` with an anonymous pass. Held-intro pass click goes to login first. | `UploadService.ts`, `UploadRouter.ts`, `PricingPage.tsx` |
| expired cookie | `HeldDeckClaimRedirect` runs only for `isLoggedIn`; a stale cookie reads as signed out, so no redirect fires. | `web/src/App.tsx`, `getUserFrom` |
| free | Claims a signup hold; in the pass-first arm a free signup claim is capped at the 21-card preview. Plan holds are not claimable while free. | `ClaimHeldDeckUseCase` (`holdKeys`) |
| free over the limit | Plan hold created; claim answers 409. | `ClaimHeldDeckController` |
| paying / pass holder | Claims plan holds, at most 5 per claim. A pass token on any signed-in request is claimed through `X-Pass-Claim` / `X-Pass-Token`. | `ClaimHeldDeckUseCase`, `configureUserLocal.ts` |
| comp `ankify_access` only | Treated as free for plan holds. | `configureUserLocal.ts` |
| flags | `limit_wall_pass_first` arm is stored on held rows and read at claim. | `src/lib/upload/passFirstArm.ts`, `UploadRouter.ts` |
| MCP | Connector holds; claimed on the web after purchase. | `McpToolsService.ts` (`holdOverLimitDeck`) |
| iOS | `POST /api/iap/redeem` (`{jws, product_id}`, allowed origin plus auth) grants the plan in the app; no held-deck claim call from iOS was found. | `src/routes/IapRouter.ts` |

## Gotchas

- Holds write the source to storage; local `.env` has placeholder `SPACES_*` values, so a signup hold fails locally and the visitor gets the `/limit?kind=anonymous` redirect instead. UNVERIFIED by a run.
- Claim emails are not sent locally: without `SENDGRID_API_KEY` the email service only logs.
- `HeldDeckClaimRedirect` checks once per browser session; clear sessionStorage between runs.
- Nothing here was driven past the smoke pages above.
