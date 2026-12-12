# Ankify (Auto Sync)

The Notion to Anki sync control panel: clients, synced databases and sync history.

## API routes

- `GET /api/ankify/clients`
- `POST /api/ankify/clients`
- `GET /api/ankify/subscriptions`
- `GET /api/ankify/sync-logs`

## Entry files

- `web/src/pages/AnkifyPage/`
- `src/routes/AnkifyRouter.ts`
- `src/lib/ankify/access.ts`
- `src/lib/ankify/FEATURE.md`

## How to verify

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /ankify/setup
```
