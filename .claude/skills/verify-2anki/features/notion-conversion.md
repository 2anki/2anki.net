# Notion conversion

Connect Notion, pick a page or database, and convert it to a deck. Parser rules and card options shape the result.

## API routes

- `GET /api/notion/connect`
- `POST /api/notion/pages`
- `POST /api/notion/convert/`
- `GET /api/notion/preview/:id`
- `GET /api/notion/database/:id/preview`
- `GET /api/rules/find/:id`
- `POST /api/rules/create/:id`
- `GET /api/settings/card-options`

## Entry files

- `web/src/pages/SearchPage/`
- `web/src/pages/ImportPage/`
- `web/src/pages/PreviewPage/`
- `web/src/pages/DatabasePreviewPage/`
- `web/src/pages/RulesPage/`
- `web/src/pages/CardOptionsPage/`
- `src/routes/NotionRouter.ts`
- `src/routes/ParserRulesRouter.ts`
- `src/routes/SettingsRouter.ts`
- `src/services/NotionService/`

## How to verify

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /notion
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /card-options
```
