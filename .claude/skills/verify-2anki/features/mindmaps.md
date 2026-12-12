# Mind maps

Build a mind map and export it as a deck.

## API routes

- `GET /api/mindmaps`
- `POST /api/mindmaps`
- `GET /api/mindmaps/:id`
- `PATCH /api/mindmaps/:id`
- `DELETE /api/mindmaps/:id`
- `POST /api/mindmaps/:id/export`

## Entry files

- `web/src/pages/MindmapsPage/`
- `src/routes/MindmapRouter.ts`

## How to verify

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /mindmaps
```
