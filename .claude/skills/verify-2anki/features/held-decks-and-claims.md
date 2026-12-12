# Held decks and claims

Decks held until the visitor signs up or buys, and claiming a held deck, pass or subscription onto an account.

## API routes

- `GET /api/upload/claim`
- `POST /api/upload/claim`
- `POST /api/upload/claim/recovery`
- `POST /api/upload/claim/pass`
- `POST /api/subscriptions/claim`
- `POST /api/subscriptions/claim/confirm`
- `POST /api/passes/claim/confirm`

## Entry files

- `web/src/pages/AccountClaimPage/`
- `web/src/components/HeldDeckClaimRedirect/`
- `src/routes/UploadRouter.ts`
- `src/routes/SubscriptionClaimRouter.ts`

## How to verify

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /account/claim
```
