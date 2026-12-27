## Spec: Confirm it's you before deleting an account

Decided by Alexander on 2026-12-27: deleting an account first confirms the user, with their password, or for an account with no password (magic link, Google, Apple) a one-time code emailed to the account address. A stolen or shared session alone must not be able to delete the account.

**Outcome**: `POST /api/users/delete-account` deletes only when the request carries fresh proof of the account owner. A session cookie alone is refused.

**Goal alignment**: none of simpler, faster or more beautiful; this is hardening. It earns its place because deletion is the one irreversible action a session can take, and it also cancels paid plans.

**Problem**: Today the route takes no body (`src/routes/UserRouter.ts`, `UsersController.deleteAccount`). Anyone holding the `token` cookie, from a shared computer or a leaked session, can delete the account, its decks and its subscription in one request.

**Riskiest assumption**: that every caller of the route can collect the proof. It is false today for the shipped iOS/Mac app (see Open questions), which is why this spec stops before implementation.

**Smallest test**: route-level tests: no proof refused with a coded 4xx, wrong password refused, right password deletes, code flow deletes, an expired or reused code refused, the code-request and attempt limits hold.

**What this removes**: the one-click delete with a cookie alone. Nothing user-visible is removed.

**Primary action**: confirm, then delete.

**Default behavior**: password accounts see a password field in the existing delete dialog; passwordless accounts see "Email me a code" and a code field.

**Surface vocabulary**: `/account` deletion dialog (`web/src/pages/AccountPage/components/AccountDeletion.tsx`) and `/delete-account` (`web/src/pages/DeleteAccountPage/DeleteAccountPage.tsx`), both through `Backend.deleteAccount`.

**Scope**:

- In: route body `{ password }` or `{ code }`; `POST /api/users/delete-account/code` to email a code; password check through the async bcrypt compare in `AuthenticationService`; code six digits, single use, 10 minutes, stored as `hmacToken(code)` in a new table (migration plus kanel in the same PR), never logged; per-account and per-IP limits on code requests and attempts reusing `routes/middleware/ipRateLimit.ts`; both web surfaces; strings in all 10 locales.
- Out: changing how sign-in works; the ops delete command (`OpsDeleteAccountController`), which acts on an ops session and is untouched; the inactivity deletion job.

**User story**: As an account owner, I want deletion to ask me to prove it's me, so that someone using my signed-in browser can't erase my decks or cancel my plan.

**Acceptance criteria**:

- [ ] No body: 403 `{ code: 'reauth_required', method: 'password' | 'email_code' }`, nothing deleted, no Stripe call.
- [ ] Wrong password or code: 403 `{ code: 'reauth_failed' }`; a correct one deletes as today (409 out-of-reach plan and 502 Stripe failure unchanged).
- [ ] A code works once, expires after 10 minutes, and only for the account it was sent to.
- [ ] Code requests and attempts are rate-limited; the limit returns 429.
- [ ] Copy passes VOICE.md; WCAG AA (labelled fields, errors announced).
- [ ] The shipped iOS/Mac app keeps a working deletion path (see Open questions).

**Open questions**:

- The shipped iOS/Mac app (`Laer-Smart/2anki.app`, `APIClient.deleteAccount`, read 2026-12-27 at version 1.0.17) sends `POST /api/users/delete-account` with no body and its session cookie, right after a confirmation dialog, and collects no password or code. Under this spec every app deletion would fail: a 403 shows "Your account doesn't have access to that.", a 400 shows the server's message. App Store guideline 5.1.1(v) requires deletion inside the app, so the app must ship a matching flow before the server enforces this. [NEEDS CLARIFICATION: which app path do we take? (a) the app adds the same password / emailed-code step, (b) the app re-signs-in with Apple and sends a fresh identity token, which the server already verifies for Apple sign-in, (c) the server enforces proof on web sessions only until an app release with (a) or (b) is live, which leaves the stolen-session hole open for app sessions in the meantime]
- Should a 2FA-style "recent sign-in within N minutes" count as proof? Recommend no: a freshly stolen session passes it.

**Out of scope (next iteration)**: confirming other sensitive actions (email change, password change, token revocation) the same way.
