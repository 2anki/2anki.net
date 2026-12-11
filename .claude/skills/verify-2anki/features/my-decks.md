# My decks

The signed-in list of decks made on the account, with running jobs, download, preview, delete and share.

## Sub-features

- Deck list `GET /api/upload/mine`, delete `DELETE /api/upload/mine/:key` (`src/routes/UploadRouter.ts`); Dropbox and Drive lists and deletes.
- Jobs `GET /api/upload/jobs`, cancel or remove `DELETE /api/upload/jobs/:id`, restart `POST /api/upload/jobs/:jobId/restart`, report `GET /api/upload/jobs/:jobId/report`.
- Download `GET /api/download/u/:key` (`src/routes/DownloadRouter.ts`, `RequireAuthenticationOrLogin`).
- Deck preview `/preview/apkg/:key` (`GET /api/apkg/:key/meta|cards|media`, `src/routes/ApkgRouter.ts`), edited download.
- Share: `POST /api/shares` and `DELETE /api/shares/:token` from `PreviewApkgPage/SharePopover.tsx`; the public page `/s/:token` reads `GET /api/shares/:token/meta|cards|media` (IP rate limited, `src/routes/ShareRouter.ts`).
- `/uploads` redirects to `/downloads`.

## How to get to it (user POV)

- Sidebar "My decks" (`nav.myDecks`), the upload success panel ("{{deckName}} was saved to your downloads"), async uploads (`/downloads?started=1`) and the Notion convert row ("Added to My decks — view").
- Page heading "My decks" (`downloads.title`, `web/src/pages/DownloadsPage/DownloadsPage.tsx`); empty state "No decks yet".
- Row actions by aria-label (`downloads.actions.*` in `common.json`): "Download {{name}}" (a link to `/api/download/u/:key`), "Preview {{name}}" (to `/preview/apkg/:key`), "Delete {{name}}", plus "Restart job", "Cancel {{name}}", "Remove {{name}}" on jobs.

## Driving it with Playwright

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /downloads   # signed out: /login?redirect=%2Fdownloads
```

Signed in (UNVERIFIED, no seeded user): open `/downloads`, wait for `GET /api/upload/mine` and `GET /api/upload/jobs`, then `getByRole('link', { name: 'Download <deck name>' })` and expect a `download` event.

## Who reaches it

| Population | What happens | Decided in |
| --- | --- | --- |
| signed-out | `/downloads` and `/preview/apkg/:key` redirect to login; `/s/:token` is public. | `RequireAuth` in `web/src/App.tsx`, `ShareRouter.ts` |
| expired cookie | `RequireAuth` redirects to `/login?redirect=<path>` as soon as the locals carry no `user.id` (`isLoggedIn` in `web/src/App.tsx`); an API call that still goes out answers 401. `/s/:token` stays public. | `RequireAuth` in `web/src/App.tsx`, `RequireAuthentication` |
| every signed-in kind (free, paying, pass holder incl. iOS-bought, Auto Sync, comp, throwaway email, credit pack or gift holder, unproven subscriber) | Same list and actions: the deck routes check only `RequireAuthentication`. Jobs appear for Notion conversions and for uploads that went async. | `src/routes/UploadRouter.ts`, `UploadService.ts`, `NotionController.convert` |
| held-deck claim after sign-up | A claimed deck comes back from `POST /api/upload/claim` with a `downloadKey`, the same key shape the list downloads from. | `ClaimHeldDeckController.ts` |
| flags | None on the deck list and preview routes; `UploadRouter.ts` reads `limit_wall_pass_first` only for held-deck claims. | `src/routes/UploadRouter.ts` |
| MCP | `list_my_decks` and `get_deck_preview` read the same decks; connector decks download without login through `GET /api/mcp/decks/:objectId/download`. A deck held for a plan has no jobs row, so it is in neither list; on an empty account `list_my_decks` adds a note on how to make a deck unless a plan hold is waiting (`hasConnectorPlanHold`). | `src/services/mcp/McpToolsService.ts`, `src/routes/McpDeckDownloadRouter.ts` |
| iOS | Which routes the app uses to list decks is UNVERIFIED; it lives in the separate app repo. | not in this repo |

## Gotchas

- Downloads and previews read storage; with placeholder `SPACES_*` in local `.env` they fail locally, and so does any signed-in upload's stored copy.
- Job polling runs every 3 s while a job is active and every 10 s otherwise (`web/src/pages/DownloadsPage/hooks/useJobs.tsx`); wait for the job to leave the active state rather than sleeping.
- Signed-in paths are UNVERIFIED by this skill.
