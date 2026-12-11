# Mind maps

Build a mind map in the browser and export it as a deck. Limits are tiered across both paid gates.

## Sub-features

- List and create: `GET`/`POST /api/mindmaps` (`src/routes/MindmapRouter.ts`, all `RequireAuthentication`).
- Edit, rename, delete: `GET`/`PATCH`/`DELETE /api/mindmaps/:id`.
- Export to a deck: `POST /api/mindmaps/:id/export`.
- Node images: `POST /api/mindmaps/:id/images` (5 MB; png, jpeg, gif, webp), served from `GET /api/mindmaps/images/:userId/:mapId/:file`.

## How to get to it (user POV)

- Sidebar "Mind maps" (`nav.mindMaps`) goes to `/mindmaps`.
- "New map" (`mindmaps.newMap` in `web/src/lib/i18n/locales/en/tools.json`) creates a map and opens `/mindmaps/<id>`.
- At the cap the client opens `MindmapLimitModal` before calling the API: "You've reached your limit of {{count}} mind maps", "Upgrade" (to `/pricing/?source=mindmap-limit`, only when `canUpgrade`), "Not now" or "Close".
- Editor: "Rename map", node actions rename, delete and color, "Back" to `/mindmaps`.

## Driving it with Playwright

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /mindmaps   # signed out: /login?redirect=%2Fmindmaps
```

Signed in (UNVERIFIED): `getByRole('button', { name: 'New map' })`, expect `POST /api/mindmaps` 201 or 200 and a URL of `/mindmaps/<id>`; delete with the aria-label "Delete {{title}}".

## Who reaches it

| Population | Maps / nodes per map | Decided in |
| --- | --- | --- |
| signed-out or expired cookie | Login redirect; API 401. | `RequireAuth`, `MindmapRouter.ts` |
| free | 3 / 50 | `resolveMapLimit` in `src/usecases/mindmaps/CreateMindmapUseCase.ts`, node check in `UpdateMindmapUseCase.ts`, values in `src/lib/limits.ts` |
| paying / pass holder (`isPaying`) | 25 / 250 (`SUBSCRIBER_MAP_LIMIT`, `SUBSCRIBER_NODE_LIMIT`) | same |
| lifetime or Auto Sync product | unlimited. `getUserActiveSubscriptions` in `src/services/SubscriptionService.ts` keeps an `email`-matched row only when `payerAddressIsProven`. | `hasAnkifyAccess` via `resolveUserContext` in `src/controllers/MindmapController.ts` |
| unproven email-matched subscriber | Free tier (3 / 50): not `isPaying`, and the row is dropped before `hasAnkifyAccess`. | `getIsSubscriber`, `getUserActiveSubscriptions` |
| throwaway email / credit pack / AI-credit gift | No rule of their own: the free or paying tier applies. | `CreateMindmapUseCase.ts` (no other input) |
| comp `ankify_access` only | **not** unlimited: `resolveUserContext` passes only `{ patreon }` to `hasAnkifyAccess`, so comp falls to the free or paying tier. | `MindmapController.ts` |
| over the cap | 402 with code `mindmap_limit` (`MindmapLimitError`, carrying the caller's cap); `GET` returns `access { freeMapLimit, currentCount, hasUnlimited, canUpgrade }`. | `CreateMindmapUseCase.ts`, `ListMindmapsUseCase.ts` |
| flags / MCP / iOS | None found. | |

## Gotchas

- Images and export go through `StorageHandler`; placeholder `SPACES_*` in local `.env` makes them fail locally. UNVERIFIED by a run.
- The comp gap above is a real difference from Ankify, where comp users have full access. Name it in any mind map PR's reach section.
- Only the signed-out redirect was driven by this skill.
