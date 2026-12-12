# Limit wall and pricing

The page shown when a deck goes over the card limit, and the plans page.

## API routes

- `GET /api/pricing`
- `GET /api/checkout/prices`
- `POST /api/checkout/pass/24h`
- `POST /api/checkout/pass/7d`
- `POST /api/checkout/pass/120d`
- `POST /api/checkout/unlimited`
- `POST /api/checkout/credit-pack`

## Entry files

- `web/src/pages/LimitPage/`
- `web/src/pages/PricingPage/`
- `src/routes/CheckoutRouter.ts`
- `src/usecases/users/CheckMonthlyCardLimitUseCase.ts`

## How to verify

Look only; a pass or plan button starts a checkout call.

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke '/limit?kind=anonymous&cards=40'
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /pricing
```
