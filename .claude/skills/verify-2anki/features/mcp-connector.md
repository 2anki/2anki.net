# MCP connector

The 2anki connector for Claude and ChatGPT: an OAuth-protected MCP server that makes decks from chat. No web route of its own; its users reach the web through the plans link and the no-login download link.

## Sub-features

Tools registered in `src/services/mcp/McpServerFactory.ts` (through its `registerTool` wrapper), implemented in `src/services/mcp/McpToolsService.ts`:

- `create_deck`: deck from front/back cards written in the chat.
- `convert_to_deck`: deck from text plus a filename, or from a URL (fetches the web).
- `photo_to_deck`: deck from a photo; counts against the monthly photo limit. It calls `generateCards` directly, so a photo with no obvious cards gets no clarify read or `needs_choice` (see photo-to-deck.md).
- `list_my_decks`: the account's decks (default 20, max 100). An empty list carries a note on how to make a deck, except when a plan hold is waiting (`hasConnectorPlanHold`), and every result records `empty` on `mcp_tool_result`.
- `get_deck_preview`: cards of an earlier deck.
- `deck_capabilities`: what the tools support.

Around them: OAuth 2.1 with PKCE and dynamic client registration (`src/services/mcp/oauth/`, `src/routes/mcp/createMcpRouter.ts`), the no-login download `GET /api/mcp/decks/:objectId/download` (`src/routes/McpDeckDownloadRouter.ts`), held cards with a plans link, and connector arrival counting on `GET /pricing/?ref=mcp` (`src/routes/DefaultRouter.ts`, `src/controllers/ConnectorArrivalController.ts`).

## How to get to it (user POV)

- In Claude or ChatGPT the user adds the 2anki connector, signs in to 2anki at `/mcp/authorize` (no web session: redirect to `/login?redirect=<authorize url>`), approves the consent page, then asks for a deck.
- The tool result carries a download link that works without logging in, and, when the deck went over the free limit, `next_step.plans_url`: `https://2anki.net/pricing/?ref=mcp&k=<kind>&a=<arm>[&held_until=YYYY-MM-DD]`.
- On the web, `?ref=mcp` switches `/pricing` to the `mcp-day-first` order and shows the connector intro (`pricing.connectorIntro`, `pricing.connectorHeldIntro` and their `SignedOut` variants in `common.json`).

## Driving it with curl

Without a token, the endpoint is drivable for its refusal only:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:2020/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'
```

Driven on 2026-12-11: 401 with `WWW-Authenticate: Bearer error="invalid_token" … resource_metadata="https://2anki.net/.well-known/oauth-protected-resource/mcp"`, which also shows the `MCP_ISSUER_URL` default below.

With a token (UNVERIFIED end to end): register a client with `POST /mcp/register`, run authorize plus consent in a browser that holds the `token` cookie, exchange the code at `POST /mcp/token` (PKCE), then:

```bash
curl -s -X POST http://localhost:2020/mcp -H 'Authorization: Bearer mcp_at_<token>' \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"create_deck","arguments":{"deckName":"T","cards":[{"front":"Q","back":"A"}]}}}'
```

Start the server with `MCP_ISSUER_URL=http://localhost:2020`, or resource metadata and download links point at `https://2anki.net` (`src/services/mcp/mcpBaseUrl.ts`). The plans-page half is drivable now: `node .claude/skills/verify-2anki/scripts/drive.mjs smoke '/pricing/?ref=mcp'`.

## Who reaches it

| Population | What happens | Decided in |
| --- | --- | --- |
| signed-out | `POST /mcp` 401; authorize redirects to `/login`. No anonymous tools. | `requireBearerAuth` in `src/routes/mcp/createMcpRouter.ts`, `KnexOAuthProvider` in `src/services/mcp/oauth/` |
| expired token | Access tokens live 1 h, refresh tokens 30 d (`src/services/mcp/oauth/tokens.ts`); a deleted user gets 401 `invalid_token`. | `onAuthenticatedPost` in `src/routes/McpRouter.ts` |
| free | 100 cards a month, same locals as the web (`applyUserLocals`). | `src/routes/McpRouter.ts` |
| free over the limit | Single text sources (md, txt, csv, tsv, html, htm) are cut and the rest held for 7 days (`holdConnectorDeckForPlan`); the result carries `next_step.plans_url`, `cards_held_back`, `held_until`. A flat `create_deck` takes this path too (its cards are serialised to markdown). A `create_deck` with subdecks gets the cards that fit in deck order (`firstCardsInDeckOrder`: the first subdeck fills before the next starts), keeps its subdecks for those cards, and saves every card as a card list for a plan (`subdeckDeckOverLimit` and `holdPartForPlan` in `McpToolsService.ts`, `src/services/mcp/subdeckCardList.ts`); with nothing left the whole list is held and no deck is built, and a failed save refuses it. Other sources, such as a PDF, xlsx or zip through `convert_to_deck`, are refused. | `isConnectorPlanHoldEligible` (`src/lib/upload/isConnectorPlanHoldEligible.ts`), `heldPlanStep` and `holdOverLimitDeck` in `McpToolsService.ts` |
| throwaway email, not paying | Free terms read `disposable_email`: a 21-card deck cap while 21 or more cards are left this month (`cardAllowanceFor`, `CheckMonthlyCardLimitUseCase.ts:22-23`; below that the ordinary free limit applies), and the limit copy states the after-reset cap (`freeTermsFor`, `McpToolsService.ts:1440`; `freeCardTerms` and `onThrowawayTerms` in `src/services/mcp/limitHandoff.ts`). `photo_to_deck` gets no free photos unless bought credits cover them: the 429 `disposable_email` becomes a `ThrowawayEmailPhotoError` on the photo path (`McpToolsService.ts:820-821`, `McpServerFactory.ts:964-974`, `PhotoToFlashcardsUseCase` `losesFreePhotos`). | `McpToolsService.ts`, `limitHandoff.ts` |
| paying / pass holder | No card check. A pass bought on the web or in iOS is a `user_pass` row, read by `applyUserLocals`; a signed-out anonymous pass (`X-Pass-Token`) never reaches MCP, which has no such header. | `isPaying`, `src/routes/McpRouter.ts` |
| unproven email-matched subscriber | Free: the row does not count until `payerAddressIsProven`. | `getIsSubscriber` (`AuthenticationService.ts:337-357`) |
| bought credit pack | Covers `photo_to_deck` for a throwaway account (`losesFreePhotos`); whether card decks ever take the credit-paid path is UNVERIFIED (`creditsForUpload` only runs for uploads that ask for Claude cards). | `PhotoToFlashcardsUseCase` |
| AI-credit gift | Not read by the MCP tools; a gift does not pay for `photo_to_deck` (`withAiBudget(userId)` builds a subject with `aiGift` null, `src/lib/claude/aiSpendGuard.ts:115-116`). | `McpToolsService.ts` |
| Auto Sync | Paying only through the subscriber rule (row on `linked_email` or a proven `email`); no Auto Sync tool exists. | `getIsSubscriber` |
| comp `ankify_access` only | Free. | `configureUserLocal.ts` |
| experiment arms | Limit copy arm by user id parity: even = `b`, odd = `a`. The `signed_in_wall_split` arm is always `off` for MCP (`uploadEntry` is `mcp`). | `connectorArmFor` in `src/lib/mcp/connectorLink.ts`, `src/services/mcp/FEATURE.md` |
| iOS | Not a caller: the app talks to the web API with its own session (`/auth/apple/native`), not to `POST /mcp`, which accepts only OAuth bearer tokens. | `requireBearerAuth` |
| web | The plans link and `?ref=mcp` change `/pricing`; claims go through `GET`/`POST /api/upload/claim`. | `usePricingOrderVariant`, `PricingPage.tsx` |

## Gotchas

- `photo_to_deck` and Claude-backed conversions call Anthropic and cost money; do not drive them with a real key.
- Decks and holds are stored through `StorageHandler`; with the placeholder `SPACES_*` values in local `.env`, download links and holds fail locally.
- `GET` and `DELETE /mcp` answer 405; `/mc`, `/mcp.` and `POST /` redirect 308 to `/mcp`.
- The OAuth endpoints are rate limited per IP (authorize 30/min, token 60/min, register 10/hour); a scripted loop trips them.
- The Accept header requirement comes from the MCP SDK transport, not repo code. UNVERIFIED.
- Tool calls with a real token were not driven by this skill. UNVERIFIED.
