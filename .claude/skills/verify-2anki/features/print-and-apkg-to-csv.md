# Print and apkg to CSV

Turn an `.apkg` into a printable PDF, or export it to CSV (the apkg-to-csv slug of `/convert/:slug`).

## API routes

- `POST /api/apkg/pdf`
- `POST /api/apkg/pdf/preview`
- `POST /api/apkg/csv`

## Entry files

- `web/src/pages/PrintPage/`
- `web/src/pages/ConvertLandingPage/`
- `src/routes/ApkgRouter.ts`

## How to verify

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /print
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /convert/apkg-to-csv
```
