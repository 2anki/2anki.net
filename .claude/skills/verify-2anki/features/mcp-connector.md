# MCP connector (Claude, ChatGPT)

The 2anki connector for AI assistants: tools that build decks from a conversation. It has no web page of its own.

## API routes

- `POST /mcp`

## Entry files

- `src/routes/McpRouter.ts`
- `src/routes/mcp/createMcpRouter.ts`
- `src/services/mcp/McpToolsService.ts`

## How to verify

Without a token the endpoint answers 401 (`src/routes/mcp/createMcpRouter.test.ts` covers it):

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:2020/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'
```

A tool call needs an OAuth token from the connector's authorize flow; `.claude/MCP_README.md` covers the setup.
