# Notion conversion

Connect a Notion workspace, search it, and convert a page or database into a deck. The result arrives as a job on My decks.

## Sub-features

- Connect Notion (OAuth): `GET /api/notion/get-notion-link`, then `/api/notion/connect/init` and the callback `/api/notion/connect` (`src/routes/NotionRouter.ts`).
- Search pages and databases: `POST /api/notion/pages`; top-level picker `POST /api/notion/top-level-pages`.
- Convert: `POST /api/notion/convert` with `{id, type, title, frontField?, backField?, rescueRule?}` (`NotionController.convert`).
- Preview a page (`/preview/:id`) or a database (`/preview/database/:id`, `GET /api/notion/database/:id/preview`).
- Per-page rules (`/rules/:id`, `GET /api/rules/find/:id`, `POST /api/rules/create/:id`) and card options (`/card-options`; `/settings/card-options` redirects there).
- Anki to Notion import (`/import`, `POST /api/apkg/import`, then `GET /api/apkg/import/:jobId/status`).
- `/search` redirects to `/notion`.

## How to get to it (user POV)

- Sidebar "Notion to Anki" goes to `/notion`; "Anki to Notion" goes to `/import` (`web/src/components/AppShell/Sidebar.tsx`).
- Not connected: `ConnectNotion` (`web/src/pages/SearchPage/components/ConnectNotion.tsx`) shows "Connect your Notion workspace" with the link "Connect to Notion" and "Upload a file" (to `/upload`).
- Connected: each result row has "Convert" (aria-label "Convert to Anki"), a preview link, "Configure rules for {{title}}" and "Open {{title}} in Notion" (`web/src/pages/SearchPage/components/SearchObjectEntry/index.tsx`, strings in `web/src/lib/i18n/locales/en/search.json`).
- After Convert the row reads "In progress", then "Added to My decks — view".

## Driving it with Playwright

Without a Notion integration only the signed-out redirect and the connect screen can be driven:

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /notion          # signed out: expect /login?redirect=%2Fnotion
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /card-options    # public page
```

Signed in and connected (UNVERIFIED, needs a Notion token for the owner):

| Step | Selector or call |
| --- | --- |
| search | type into the search box; watch `POST /api/notion/pages` |
| convert | `getByRole('button', { name: 'Convert to Anki' }).first()`; expect `POST /api/notion/convert` 202 `{jobId}` |
| result | poll `GET /api/upload/jobs` (the web polls every 3 s while a job runs, `web/src/pages/DownloadsPage/hooks/useJobs.tsx`) |

## Who reaches it

| Population | What happens | Decided in |
| --- | --- | --- |
| signed-out | Every route here except `/card-options` is `requireAuth`: redirect to `/login?redirect=<path>`. | `RequireAuth` in `web/src/App.tsx` |
| expired cookie | `RequireAuth` redirects to `/login?redirect=<path>` as soon as the locals carry no `user.id` (`isLoggedIn` in `web/src/App.tsx`); an API call that still goes out answers 401. | `RequireAuth` in `web/src/App.tsx`, `RequireAuthentication` |
| free | One conversion at a time (402 `free_plan_one_at_a_time`); free conversions fetch one Notion page of blocks. | `NotionController.convert` (`enforceJobLimit`), `src/services/NotionService/FEATURE.md` |
| free over the limit | `/notion` shows the lock panel ("Get Day Pass", "See plans"); convert answers 402 `monthly_limit`. A job that crosses the limit is cut to what is left (`truncateDecksToCardLimit`), or failed with `monthly_limit` when nothing is left or the owner is in the `wall` arm. No held deck is made on this path. | `web/src/pages/SearchPage/SearchPage.tsx`, `NotionController.convert`, `src/lib/storage/jobs/helpers/performConversion.ts:381-420` |
| throwaway email, not paying | The job is cut at the 21-card deck cap even with allowance left (`cutAtDeckCap`, `performConversion.ts:381`), and the paywall event's arm is forced to `off` when a deck cap applied (`performConversion.ts:507`). The cap binds only while 21 or more cards are left this month (`CheckMonthlyCardLimitUseCase.ts:22-23`); below that `deckCap` is null and the ordinary free rules apply, wall split included (`performConversion.ts:381-385`), so a throwaway account in the `wall` arm is refused, not cut. | `cardAllowanceFor`, `performConversion.ts` |
| paying / pass holder | No allowance check; full pagination; `DELETE /api/notion/block/:id` and `/render-block/:id` need `RequirePaying`. | `NotionController.convert`, `src/routes/NotionRouter.ts` |
| unproven email-matched subscriber | Free: the row does not count until `payerAddressIsProven`. | `getIsSubscriber` (`AuthenticationService.ts:337-357`) |
| Auto Sync | Paying only through the subscriber rule (row on `linked_email` or a proven `email`) or `patreon`. | `getIsSubscriber`, `configureUserLocal.ts` |
| bought credit pack or AI-credit gift | Not read on this path: neither `NotionController` nor `performConversion` references them, so a credit holder converts on free terms. | grep of both files |
| comp `ankify_access` only | Free. | `configureUserLocal.ts` |
| experiment arms | Browser jobs from non-paying owners get `signedInWallArmFor(owner)`; native app callers are `off`; a throwaway deck cap bypasses the split only while it binds (see above). | `NotionController.convert`, `src/lib/upload/signedInWallArm.ts`, `performConversion.ts` |
| Notion-connected vs not | Not connected sees `ConnectNotion`; convert without a token fails before any job. | `SearchPage`, `NotionController.convert` |
| MCP / iOS | No MCP tool reads Notion. The native app calls the same convert route (arm `off`). | `NotionController.convert` |

## Gotchas

- Local dev has no `NOTION_CLIENT_ID` / secret / redirect URI, so nothing past the connect link can be driven. Do not paste a real Notion token into the local DB.
- The result is a job, not a download: prove it on `/downloads`, not on `/notion`.
- In production `/notion` and `/search` also pass `ensureIsLoggedIn` in `src/routes/DefaultRouter.ts`, so a direct load without a cookie is a 302 before the SPA runs. Through vite on :3000 that server route never runs (vite serves the page, only `/api` is proxied); the redirect you see locally is the SPA's `RequireAuth`.
- Everything past the connect screen is UNVERIFIED by this skill.
