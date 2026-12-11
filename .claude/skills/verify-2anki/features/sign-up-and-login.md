# Sign-up and login

Describe only. Do not create accounts against shared data, and never touch auth code from a verify run.

## Sub-features

- Email and password login `POST /api/users/login` (response `{token, redirect}` plus the cookie), magic link `POST /api/users/magic-link` then `/auth/magic?token=` (`GET /api/users/magic/:token`, `POST /api/users/magic/confirm`).
- Register `POST /api/users/register` (`web/src/components/forms/RegisterForm.tsx`).
- Forgot password `/forgot` (`POST /api/users/forgot-password`) and new password `/users/r/:id` (`POST /api/users/new-password`).
- Providers, each an `<a>` to an init route (`web/src/components/forms/With*Link.tsx`): `/api/users/auth/google/init`, `/api/users/auth/microsoft/init`, `/api/users/auth/notion/init`, `/api/users/auth/apple/init`; native Apple `POST /auth/apple/native`.
- Logout `POST /api/users/logout`.

## How to get to it (user POV)

- "Sign in" and "Create a free account" links on the limit wall, the header, and every `requireAuth` route's redirect to `/login?redirect=<path>`.
- The three photo landing entries send a signed-out visitor to `/register?source=<page>&redirect=/photo-to-deck` (`PhotoToDeckStart.tsx`); `/anki-to-notion` links to `/register?source=/anki-to-notion` (`ctaHref`).
- Login form (`web/src/pages/LoginPage/components/LoginForm/index.tsx`): `input[name=email]`, "Email me a sign-in link", "Use password instead" (reveals `input[name=password]`), "Log in", "Forgot your password?", "Sign up — it's free".
- Register: `name=email`, `name=password`, the `name=tos` checkbox, "Create account". Success sets `location.href` to the sanitized redirect or `/upload/` (`RegisterForm.tsx`).

## Driving it with Playwright

Look only:

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /login
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /register
node .claude/skills/verify-2anki/scripts/drive.mjs smoke '/login?redirect=%2Fdownloads'
```

## Who reaches it

| Population | What happens | Decided in |
| --- | --- | --- |
| signed-out | Sees the forms. | `web/src/App.tsx` |
| signed in | In production `GET /login` redirects a valid session to `getRedirect` (default `/upload`). Through vite the SPA renders the form. | `checkUser` in `src/controllers/UsersControllers.ts`, `getRedirect.ts` |
| expired or stale cookie | `getUserFrom` returns null and the cookie stays. APIs answer 401 (`RequireAuthentication`), HTML routes behind `RequireAuthenticationOrLogin` 302 to `/login?redirect=`. Prerendered pages still get `data-auth="1"` because a `token` cookie exists. | `src/services/AuthenticationService.ts`, `src/routes/middleware/`, `sendIndex.ts`, `src/lib/http/sessionHint.ts` |
| prerendered pages, signed in | First paint uses the `data-auth` hint for layout; the home page then sends signed-in users to `/upload`. | `web/src/lib/sessionHint.ts`, `HomePage.tsx` |
| held-deck claim after sign-up | Register redirects to `/upload` by default; `HeldDeckClaimRedirect` then finds the signup hold for the `anon_id` cookie and `/upload` claims it. | `RegisterForm.tsx`, `HeldDeckClaimRedirect.tsx`, `ClaimHeldDeckUseCase` |
| anonymous pass buyer signing up | The pass token in the browser is sent as `X-Pass-Claim` and claimed onto the new account on the first signed-in request (`claimPassForUser`). | `configureUserLocal.ts` |
| throwaway email | Sign-up is allowed; `getLocals` reports `disposable_email` (true only while not paying, `UsersControllers.ts:506`), and card and photo terms change (README population table). | `UsersControllers.ts` |
| flags | None on sign-up or login; the locals read afterwards carry `thinDeckAiOffer` (`getLocals` in `UsersControllers.ts`). | `src/routes/UserRouter.ts` |
| MCP | `/mcp/authorize` without a session redirects here and returns to the consent page after login. | `KnexOAuthProvider` in `src/services/mcp/oauth/` |
| iOS | `POST /auth/apple/native`; purchases are then redeemed onto the signed-in account through `POST /api/iap/redeem`. | `src/routes/UserRouter.ts`, `src/routes/IapRouter.ts` |

Session cookie: `token`, a JWT valid 30 days, `httpOnly: false`, `sameSite: lax`, `secure` in production (`src/shared/session.ts`); read from `req.cookies.token` in `configureUserLocal.ts`, `RequireAuthentication.ts` and `optionalAuthMiddleware.ts`.

## Gotchas

- Without `SENDGRID_API_KEY` the email service only logs, so magic links, resets and claim emails are not delivered locally.
- Provider sign-in is unconfigured locally. Google and Microsoft init routes redirect to `/login?error=google_signin_failed` / `microsoft_signin_failed` (`src/env.example`); Apple and Notion need credentials the local `.env` lacks too.
- Auth paths are on the mandatory-worktree list for edits (`.claude/agents/engineer.md`).
- Only the signed-out forms were driven by this skill.
