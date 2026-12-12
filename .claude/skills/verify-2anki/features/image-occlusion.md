# Image occlusion

Mask parts of an image and get occlusion cards.

## API routes

- `POST /api/image-occlusion`
- `POST /api/image-occlusion/draft`
- `GET /api/image-occlusion/drafts`

## Entry files

- `web/src/pages/ImageOcclusionPage/`
- `src/routes/ImageOcclusionRouter.ts`

## How to verify

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /image-occlusion
```
