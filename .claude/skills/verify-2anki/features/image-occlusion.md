# Image occlusion

Mask parts of images (diagrams, anatomy plates) and download an image occlusion deck.

## Sub-features

- Build and download: `POST /api/image-occlusion`, multipart `images` (up to 20), `OptionalAuthentication` (`src/routes/ImageOcclusionRouter.ts`).
- Drafts: `/api/image-occlusion/draft*`, signed in, stored through `StorageHandler`.
- The deck is built by `create_deck/create_io_deck.py`.

## How to get to it (user POV)

- Sidebar "Image Occlusion" (`nav.imageOcclusion`) goes to `/image-occlusion` (`web/src/pages/ImageOcclusionPage/ImageOcclusionPage.tsx`). The route is public.

## Driving it with Playwright

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /image-occlusion
```

Masking and download were not driven (UNVERIFIED); watch `POST /api/image-occlusion` and a `download` event.

## Who reaches it

| Population | What happens | Decided in |
| --- | --- | --- |
| signed-out / free | Up to 3 images (`FREE_TIER_IMAGE_LIMIT` in `ImageLimitError.ts`, enforced in `CreateImageOcclusionDeckUseCase`; client mirror in `freeTier.ts`). No drafts when signed out. | `CreateImageOcclusionDeckUseCase`, `ImageOcclusionRouter.ts` |
| paying / pass holder | No image check; the request itself caps at 20 (`upload.array('images', 20)`). | `ImageOcclusionController` (`patreon` or `subscriber`), `ImageOcclusionRouter.ts` |
| Auto Sync | Paying only through the subscriber rule (row on `linked_email` or a proven `email`). | `getIsSubscriber` |
| comp `ankify_access` only / unproven email-matched subscriber | Free tier. | `configureUserLocal.ts`, `getIsSubscriber` |
| throwaway email / credit pack / AI-credit gift | No rule of their own. | `CreateImageOcclusionDeckUseCase` reads only `isPaying` |
| expired cookie | Treated as signed out (`OptionalAuthentication`); drafts answer 401. | `ImageOcclusionRouter.ts` |
| flags / MCP / iOS | None found. | |

## Gotchas

- Drafts need storage; placeholder `SPACES_*` in local `.env` makes them fail locally.
- Only the page smoke was driven by this skill.
