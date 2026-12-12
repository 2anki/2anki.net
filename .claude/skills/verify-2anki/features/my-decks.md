# My decks

The signed-in list of made decks and running jobs, the stored-deck preview, and shared deck links.

## API routes

- `GET /api/upload/mine`
- `GET /api/upload/jobs`
- `GET /api/download/u/:key`
- `GET /api/apkg/:key/meta`
- `POST /api/shares`
- `GET /api/shares/:token/meta`

## Entry files

- `web/src/pages/DownloadsPage/`
- `web/src/pages/PreviewApkgPage/`
- `web/src/pages/SharedDeckPage/`
- `src/routes/UploadRouter.ts`
- `src/routes/DownloadRouter.ts`
- `src/routes/ApkgRouter.ts`
- `src/routes/ShareRouter.ts`

## How to verify

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /downloads
```
