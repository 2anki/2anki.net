# Upload and convert

Drop a file, get an `.apkg` back. The home page, `/upload` and the landing pages share the upload form.

## API routes

- `POST /api/upload/file`
- `POST /api/upload/sample`
- `POST /api/upload/retry-with-credential`
- `POST /api/upload/dropbox`
- `POST /api/upload/google_drive`

## Entry files

- `web/src/pages/HomePage/`
- `web/src/pages/UploadPage/`
- `web/src/pages/LandingPage/`
- `web/src/pages/ConvertHubPage/`
- `web/src/pages/ConvertLandingPage/`
- `web/src/pages/AnswersPage/`
- `src/routes/UploadRouter.ts`
- `src/services/UploadService.ts`

## How to verify

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs upload
node .claude/skills/verify-2anki/scripts/drive.mjs upload path/to/file.md --route /markdown-to-anki --expect-notes 5
```

The first uploads `fixtures/capitals.md` on `/upload` and expects 3 notes. The recipe and its selectors are in `scripts/drive.mjs`; SKILL.md describes the steps.
