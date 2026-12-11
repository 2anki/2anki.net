# Limit wall and pricing

Read-only description. Drive these pages to look, never to change prices, flags or Stripe state.

The limit wall (`/limit`) is where a visitor lands after the free allowance runs out; `/pricing` lists passes (24 h, 7 d, 120 d), the Pro subscription and the credit pack.

## Sub-features

- Monthly card limit: `MONTHLY_CARD_LIMIT` 100 and `ANONYMOUS_CARD_CAP` 21 in `src/usecases/users/CheckMonthlyCardLimitUseCase.ts` (re-exported from `src/lib/limits.ts`).
- `/limit` variants: signed out (`?kind=anonymous&cards=N`, heading "You hit the limit for converting without an account"), signed in (`?kind=card_count`, heading "You've reached your monthly limit", `LimitWall.tsx`).
- Pass checkout `POST /api/checkout/pass/{24h|7d|120d}` (optional auth), Pro `POST /api/checkout/unlimited` (auth), credit pack `POST /api/checkout/credit-pack` (auth, 503 when `CREDIT_PACK_PRICE_ID` is unset), prices `GET /api/pricing` and `GET /api/checkout/prices` (`src/routes/CheckoutRouter.ts`).
- Notion lock panel on `/notion` for free users over the limit (see notion-conversion.md).

## How to get to it (user POV)

- `/limit` is reached by redirect: from the upload form (`?kind=anonymous`, `?kind=card_count`, `?ref=upload-limit-wall`), from the Notion search page (`ref=notion-limit-wall`) and from `web/src/lib/limits/monthlyLimitRefusal.ts`.
- `/pricing` is linked from the account menu (`/pricing?from=avatar`), the footer, the limit wall and the connector plans link (`?ref=mcp`).
- Signed-out `/limit` offers "Create a free account" (`/register?redirect=/upload`) and "Sign in". Signed-in `/limit` shows the pass buttons "Get Day Pass · {{price}}", "Get Week Pass · …", "Get Semester Pass · …" (`pricing.pass.*` in `common.json`), "Upgrade to Pro" and "Back to upload".

## Driving it with Playwright

Look only. Clicking a pass button starts a real checkout call.

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke '/limit?kind=anonymous&cards=40'
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /pricing
node .claude/skills/verify-2anki/scripts/drive.mjs smoke '/pricing?ref=mcp'
```

Stable handles: `[data-testid="unlimited-card"]` and `[data-testid="pro-card"]` (`web/src/pages/PricingPage/components/`), `[data-testid="landing-pass-prices-reserved"]` (`web/src/components/LandingPassPrices/LandingPassPrices.tsx`), the list `getByRole('list', { name: 'Every pass includes' })` on the limit wall. A failed checkout shows `role="alert"` "Couldn't start checkout. Try again or email support@2anki.net."

## Who reaches it

| Population | What happens | Decided in |
| --- | --- | --- |
| signed-out | Anonymous `/limit` variant; pass checkout allowed without an account; Pro click redirects to `/login?redirect=/pricing…`; with `held_until` in the URL a pass click goes to login first. | `LimitPage.tsx`, `PricingPage.tsx`, `CheckoutRouter.ts` (optional auth on pass routes) |
| free over the limit | Signed-in wall with pass buttons. | `LimitWall.tsx`, `CheckMonthlyCardLimitUseCase` |
| paying / pass holder | Never sent to the wall: `execute()` returns early for `isPaying`. A second purchase of the same kind is refused by `RejectDuplicatePurchase`. | `CheckMonthlyCardLimitUseCase`, `CheckoutRouter.ts` |
| throwaway email | Decks capped at 21 cards; the wall shows `DisposableEmailNotice`. | `cardAllowanceFor` |
| Auto Sync / comp | Auto Sync with a subscription row is paying; comp `ankify_access` only is free and sees the wall. | `configureUserLocal.ts` |
| entitlement on the web | `GET /api/users/debug/locals` returns `user`, `locals` (`patreon`, `subscriber`, `passKind`, `passExpiresAt`, `planSource`), `entitlement`, `features`, `autoSyncActive`, `freePrintAvailable`; `PricingPage` gets `entitlement={data.locals}`. | `getLocals` in `src/controllers/UsersControllers.ts`, `web/src/App.tsx` |
| experiment arms | Pricing order: `ref=mcp` gives `mcp-day-first`, else `sellers-first`. Pass-first wall: `limit_wall_pass_first` hashes `anon_id` into `control` or `pass_first`; the web reads `features.limitWallPassFirst`, which `getLocals` does not return. | `usePricingOrderVariant.ts`, `src/lib/upload/passFirstArm.ts`, `LimitPage.tsx` |
| MCP | Arrives on `/pricing?ref=mcp`; the server counts the arrival after the response. | `src/routes/DefaultRouter.ts`, `ConnectorArrivalController.ts` |
| iOS | Native pricing lives in the app; `GET /api/native/config` returns `monthlyCardLimit` 100, `previewCardCount` 21 and `cardLimitEnabled` (flag `native_card_limit`). | `src/routes/NativeConfigRouter.ts` |

## Gotchas

- Local `.env` has a placeholder `STRIPE_KEY`; checkout calls fail locally. Prices unresolved from Stripe and unset `PASS_*_PRICE_ID` make the pass routes answer 503.
- `/limit` needs query parameters to render a meaningful variant; a bare `/limit` is not what users see.
- Connector arrival counting (`GET /pricing` in `DefaultRouter.ts`) does not run through vite on :3000.
- Signed-in variants are UNVERIFIED by this skill (no seeded user).
