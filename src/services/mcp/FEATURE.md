# mcp — the connector for Claude and ChatGPT

The MCP server behind the 2anki connector: tool registration (`McpServerFactory.ts`), the tool logic (`McpToolsService.ts`), and the copy for the monthly-limit results (`limitHandoff.ts` for the test arm; the control arm's copy lives in `McpToolsService.ts`).

## Behavior

### What to ask once connected

- The consent page (`oauth/consent.ts`), above the Allow and Cancel buttons, gives one first request to type in the chat: paste your notes and ask "Use 2anki to make Anki flashcards from these notes." It names 2anki so the assistant picks the connector rather than answering on its own. It is the same for every client, verified or not, and is the last screen 2anki shows before the person goes back to the chat.

### A completed connection

- Each authorization code redeemed for tokens (`KnexOAuthProvider.exchangeAuthorizationCode`) records one server-only `mcp_connection_completed` event: the account, `client_id` (the stored client id, never a token, code or secret) and `assistant`, read from the redirect host: `claude` (claude.ai, claude.com), `chatgpt` (chatgpt.com, chat.openai.com), `loopback`, or `other`. No client name or redirect URI is stored, since both are text the registering client chose.
- Refreshes and refused exchanges record nothing. The first connection for an account and client is its earliest event; tokens expire and are pruned, so the token tables cannot answer that later.
- A failed event write logs `[mcp-oauth] could not record a completed connection` and the tokens are still returned.

### Input bounds

- The tool schemas in `McpServerFactory.ts` cap the names, tags and identifiers before a handler runs: `deckName` and a card's `deck` at 512 characters and 20 `::` levels each (checked separately, so the combined `deckName::deck` path can be longer), tags at 100 of 100 characters each, `filename` at 255, `url` at 8192, the voice language at 35, and the `get_deck_preview` `jobId` and `key` at 512. A call over a cap gets the SDK's `Input validation error` result and does no work. The length check aborts the deck-name schema, so an over-long name is never split on `::`. Deck names, subdecks and tags sit outside the 5 MB card-text check and are repeated per card or per subdeck, so without the caps a single call could multiply one string by the card count.
- The bulk inputs have no schema cap: `convert_to_deck` `text` and `create_deck` card `front`/`back` are bounded by the 5 MB card-text check, and `photo_to_deck` `image` by the 10 MB photo check, both inside the handler.
- Unknown fields are stripped, not refused, and a refused call would break older clients. `splitByHeadings` and `splitSectionsIntoDecks` are named in the schema as ignored options for the same reason, and reported under `ignored`.

### An account with no decks yet

- `list_my_decks` on an account with no decks returns a note: `create_deck` and `convert_to_deck` make a deck, and `photo_to_deck` reads cards from a photo. An assistant checking a fresh connection then has a next step to offer instead of an empty list. The note is a statement, not an instruction to the model.
- The tool description and that note both say the list holds only decks made with 2anki, and that the connector's tools cannot read or change the decks in the user's Anki app. Accounts that only ever called `list_my_decks` were seeing the empty list day after day and never making a deck, the shape of an assistant reading "List my decks" as the user's Anki collection. The note ends by saying the decks are `.apkg` files that import into Anki; `photo_to_deck` returns cards for `create_deck` to build, not a file.
- A deck held for a plan has no jobs row, so it is not in the list. When the list is empty but the account has a plan hold waiting, the result adds no note and is not counted as empty. If that read fails, it is treated the same way, so the note never claims there are no decks when there might be one.
- Every successful `list_my_decks` result records `empty` on `mcp_tool_result`, so the share of empty lists followed by a first deck can be read. A failed lookup records none.

### Monthly-limit message test (started with the connector limit handoff spec, #5423)

The limit message is split by user id parity (`connectorArmFor` in `src/lib/mcp/connectorLink.ts`): odd ids and owners without a numeric id are the control arm `a`, even ids are the test arm `b`. No flag and no setting. The test runs 30 days from the deploy of #5522, which changed the test arm's link label on the test's first day, and is read on the share of users shown the limit who arrive from the link within 24 hours, arm against arm.

- The control arm keeps its own limit text, `next_step` fields and server instructions. Its link carries the same `claim_uid` as the test arm's, and its reset line no longer says to ask again after the reset.
- Part delivered, rest saved (test arm) — the message says how many of the deck's cards were delivered, that the others are saved on the account until a date, when free cards reset, and, only when it won't, that the full deck does not fit the free allowance after the reset; then `Plans for the N saved cards: <url>` on its own line.
- Nothing delivered, deck saved (test arm) — the same order, opening with why no file was made.
- Refused and not saved (test arm) — the message says the deck was not made or saved and when free cards reset, then a plain plans line on its own line. Whether the deck fits later is said only when the card count is known, and it counts what the limit counts (two-way cards twice).
- Whether a part-delivered deck fits after the reset counts the lines left out for having no answer, because they take up room again on the next run. When only those lines push it over the allowance, the message says neither.
- A throwaway-email account that does not pay can convert at most 21 cards at once even after the reset, so for it a deck fits after the reset only at 21 cards or fewer, and the control arm's reset line names that cap. The service reads the account's terms itself, because a cut by the month carries no cap header. When that read fails the terms are unknown, so for any account the message gives only the reset date and `fits_free_after_reset` is left out; the log line carries the error name only.
- Delivered in full with no free cards left (test arm) — one sentence with the reset date, no link and no `next_step`. It never says this deck used them up, because a picture counts as a photo and not as cards. A failed usage read never costs the user the deck.
- The copy never promises the saved cards — they are kept 7 days and then deleted, so the message says "saved until" and gives the reset date, never that they arrive at the reset. It has no urgency, no prices or plan names, does not tell the model to recommend anything, and never contains the words upgrade, pricing or checkout.
- The deck title stays out of the message — it appears only in structured fields and inside the untrusted-data wrapper.
- One link, to the plans page only — `https://2anki.net/pricing/?ref=mcp&k=<kind>&a=<arm>` plus `held_until` when cards are saved. No sign-in or session link, no link that starts a purchase, nothing that identifies a limit. The one identifying value is `#claim_uid=<user id>.<expiry>.<signature>` (`lib/mcp/connectorClaim.ts`), valid 24 hours to start a checkout (a Stripe recovery email of that checkout can complete it later, for the same account), in the fragment so it reaches no server log or page analytics. It signs nobody in and reads nothing: it only names the account a pass bought from that link belongs to, when the browser has no session (a session always wins). The plans page takes it out of the address, keeps it for the tab, and sends it with a pass checkout; Pro still asks for sign-in. Dropping or mangling a parameter still lands on a working page, and old links without `k`, `a` or `claim_uid` keep working.
- `next_step` says the same in fields (test arm) — `state`, `cards_delivered`, `cards_saved`, `saved_until`, `free_resets_on`, `fits_free_after_reset` and `link` (label and url). `plans_url`, `upgrade_url`, `cards_held_back` and `held_until` stay as aliases for one release.
- The server instruction follows the arm — the test arm is told to show the link label and url exactly as written; the control arm keeps the `next_step.plans_url` wording.
- A request for the plans page with `ref=mcp` records one server-side arrival — `connector_link_arrived` with the kind, the arm and `signed_in`. Repeats are removed when the numbers are read.
- Signing in from that page returns to it — `held_until`, `k` and the arm are kept, any other parameter is dropped, and the return is marked so it is not counted as a new arrival.
- A purchase started from a connector arrival keeps its labels — the plans page sends the kind, the arm and the saved-until date; the server checks each against its fixed set, records `limit_kind` and `arm` on `checkout_started` and `checkout_completed`, and returns a cancelled purchase to the same connector page, marked as a return. Every other purchase sends no labels and cancels to the bare plans page.
- The photo-limit message is outside the test — both arms get the same text.
- A throwaway-email account that does not pay gets no free photos, as a signed-out visitor gets none: `photo_to_deck` and `convert_to_deck` with a photo answer `not_created` with reason `disposable_email`, a line saying free photos are off on a throwaway email address and a plans link with `k=photo`, before any model call. An account holding a bought credit pack, an Ankify comp included, still converts photos within the 5-a-month cap, charged as on main; for a comp holder the comp allowance pays first, as for every AI feature; changing that order is a settlement change and out of scope. Both arms get the same text.

### A create_deck with subdecks over the free allowance

- It gets the cards that fit, the same as a flat deck: the same allowance, message, `next_step`, plans link and `paywall_shown` event, in both arms. The cards that fit are taken in deck order: the first subdeck fills before the next one starts, so a cut subdeck keeps its first cards and later subdecks are left out.
- The delivered deck keeps its subdecks for the cards it holds.
- Every card is saved for a plan as a card list (`subdeckCardList.ts`) with its subdeck, as a flat deck's source is. Saving is best effort: when it fails, the cards that fit are still delivered and the message says the rest could not be saved. With no free cards left the whole list is saved and nothing is built, and a failed save refuses the deck as before.
- A plan claim builds the full deck from that list with the create_deck builder, so its subdecks come back as they were asked for. Only a plan hold the connector saved (`source = 'mcp'`) under the card list filename is built this way; any other hold goes through the upload pipeline whatever its filename. The card list takes at most the create_deck card limit (`createDeckCardLimit.ts`).

### HTML in create_deck cards

- Cards are written as markdown and rendered by `src/lib/markdown.ts`, which escapes raw HTML except for a closed set. Bare formatting tags (`b`, `br`, `code` and the rest of `CARD_SAFE_TAGS`) and `img` with `src` and `alt` render on every markdown path.
- `div`, `p`, `span` and `pre` render only on cards from this connector (#5812). `serializeCardsToMarkdown` marks each such tag (`markConnectorStyledTags` in `src/lib/markdown/connectorStyledTags.ts`: the raw tag, hex-encoded between U+E000 and U+E001), so the mark survives markdown parsing, the upload pipeline and a held deck's later claim. A `pre` with its closing tag is marked whole, content included, so its newlines and indentation survive; the renderer passes its content through `sanitizeCardHtml`.
- The renderer's core rule restores a marked tag only when it pairs with a matching tag in the same paragraph, keeps only the attributes `sanitizeCardHtml` allows (`class`, `style`, `dir`, `lang`), and shows an unpaired or rejected tag as its original text, so a stray `</div>` cannot close the card template. Pairing is linear, and at most 256 marks per paragraph are restored; the rest show as text. A paragraph holding only restored blocks is unwrapped. Inside inline code, a fenced block, alt text, a link title or a link or image target the mark turns back into the original text.
- A markdown upload is not marked, so a tag named in prose (`Use the <div> element`) stays visible text there, as it does for AnkiApp XML and mindmap labels. Nothing strips the mark characters from uploads: a file that carries them gets the same pairing and sanitizer as a connector card.
- Each marked tag is about twice its length in bytes, and `MAX_TEXT_BYTES` is checked on the marked markdown.
