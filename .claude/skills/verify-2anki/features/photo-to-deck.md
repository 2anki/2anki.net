# Photo to deck

Take or pick photos of notes and get a deck made by Claude.

## API routes

- `POST /api/image-occlusion/photo-to-deck`

## Entry files

- `web/src/pages/PhotoToFlashcardsPage/`
- `src/routes/ImageOcclusionRouter.ts`
- `src/usecases/imageOcclusion/PhotoToFlashcardsUseCase.ts`

## How to verify

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /photo-to-deck
```

Photo conversion calls Claude, which costs money; do not drive one without approval for the spend.
