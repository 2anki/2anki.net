# Ankify (Auto Sync)

Live Notion to Anki sync for lifetime, comp and Auto Sync subscribers: a hosted Anki client per user, polling subscribed Notion pages every 5 minutes. See `src/lib/ankify/FEATURE.md`.

## Sub-features

- Setup `/ankify/setup`: provision the hosted Anki client ("Start Anki", step "Step 1 of 2").
- Control panel `/ankify`: subscriptions, conflicts (refetched every 30 s), manual dispatch.
- History `/ankify/history`: sync logs.
- API (`src/routes/AnkifyRouter.ts`, behind `RequireAnkifyAccess` except `POST /api/ankify/sessions/validate`, the reverse proxy's forward-auth call that checks the URL token and session cookie itself): `GET`/`POST /api/ankify/clients`, `GET`/`POST`/`DELETE /api/ankify/subscriptions`, `GET /api/ankify/sync-logs`, `GET /api/ankify/conflicts`, `POST /api/ankify/dispatch`.
- Polling worker `scheduleAnkifyPolling` (`src/lib/ankify/jobs/scheduleAnkifyPolling.ts`), started in `src/app/bootstrapBackgroundJobs.ts`.
- Notion webhook receiver `src/routes/AnkifyWebhookRouter.ts`: mounted, unfed.

## How to get to it (user POV)

- Sidebar "Auto Sync" (`nav.autoSync`), shown only when `locals.patreon` or `locals.autoSyncActive` is true (`web/src/components/AppShell/Sidebar.tsx`).
- `/ankify` redirects to `/ankify/setup` until a client is active and the signed-in step is acknowledged (`AnkifyPage.tsx`).
- Without access, setup shows `AnkifyPlanPanel`: "Auto Sync isn't on sale right now" with "Convert a Notion page instead" (to `/notion`).

## Driving it with Playwright

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /ankify/setup   # signed out: /login?redirect=%2Fankify%2Fsetup
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:2020/api/ankify/clients   # 401 without a cookie
```

With access (UNVERIFIED): `getByRole('button', { name: 'Start Anki' })` on `/ankify/setup`, then watch `POST /api/ankify/clients`.

## Who reaches it

| Population | What happens | Decided in |
| --- | --- | --- |
| signed-out or expired cookie | Web login redirect; API 401. | `RequireAuth` in `web/src/App.tsx`, `src/routes/middleware/RequireAnkifyAccess.ts` |
| free / paying / pass holder / throwaway email / credit pack / AI-credit gift | API 403; the web shows the plan panel and no sidebar row. A Pro subscription is paying but not Auto Sync; passes and subscriptions bought in iOS are `user_pass` rows and never grant Auto Sync. | `hasAnkifyAccess` (`src/lib/ankify/access.ts`) |
| Auto Sync subscriber | Full access: an active subscription whose `stripe_product_id` equals the `AUTO_SYNC_PRODUCT_ID` env var (`RequireAnkifyAccess.ts:26`; empty when unset, so locally none qualifies). `getUserActiveSubscriptions` in `src/services/SubscriptionService.ts` keeps an `email`-matched row only when `payerAddressIsProven`. | `hasAnkifyAccess`, `RequireAnkifyAccess.ts` |
| unproven email-matched Auto Sync subscriber | No access: the row is dropped before `hasAnkifyAccess` sees it. | `getUserActiveSubscriptions` |
| lifetime (`patreon`) | Full access. | `hasAnkifyAccess` |
| comp `ankify_access` | Full access here, though free for `isPaying` gates elsewhere. | `hasAnkifyAccess`, `autoSyncActive` in `getLocals` |
| Notion-connected | Needs the owner's Notion token; an invalid token marks it invalid and emails the user (`MarkNotionTokenInvalidUseCase`). | `bootstrapBackgroundJobs.ts` |
| flags | None. The worker skips when `INSTANCE_ID === 'singapore'`. | `bootstrapBackgroundJobs.ts` |
| MCP / iOS | No caller found. | |

## Gotchas

- Provisioning starts a Docker container (`remote-anki-client:latest`, `src/services/ankify/RacService.ts`) and needs `ANKIFY_SESSION_URL_BASE`; local dev has neither.
- Launching the local server starts the polling worker against the shared local database (`Ankify polling worker scheduled` in the server log, which `verify.sh` uses as its ready line).
- The webhook route answers 500 without `NOTION_WEBHOOK_SECRET`; Notion sends it nothing in production either.
- Only the signed-out redirect and the API refusal were driven by this skill.
