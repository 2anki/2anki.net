# 2anki feature map

One file per user-facing feature: the API routes behind it, its entry files, and how to drive it with the verify-2anki helpers. Use it to find where a feature lives before tracing its callers. It does not say who reaches a feature; trace that in the code for each change.

`src/routes/featureMap.parity.test.ts` keeps it honest. It fails when:

- a route in `web/src/App.tsx` is neither in the table below nor under "Not mapped", or a listed route no longer exists;
- the page a mapped route renders is not under its feature file's **Entry files**;
- an entry file does not exist;
- a `METHOD /path` under **API routes** is not declared by a router in `src/routes/`;
- a feature file loses a required section.

A nested route counts as covered when it or a route it is nested in is listed.

| Feature | Web routes | File |
| --- | --- | --- |
| Upload and convert | `/` `/upload` `/convert` `/convert/:slug` `/answers/:slug` `/notion-to-anki` `/notion-zu-anki` `/pdf-zu-anki` `/powerpoint-zu-anki` `/anki-to-notion` `/quizlet-to-anki` `/markdown-to-anki` `/pdf-to-anki` `/usmle-anki` `/nursing-flashcards` `/step1-anki` `/nclex-anki` `/mcat-anki` `/anki-for-japanese` `/anki-from-medical-lecture-slides` `/powerpoint-to-anki` `/goodnotes-to-anki` `/ai-flashcard-generator` | [upload-and-convert.md](./upload-and-convert.md) |
| Notion conversion | `/notion` `/search` `/import` `/preview/:id` `/preview/database/:id` `/rules/:id` `/card-options` `/settings/card-options` | [notion-conversion.md](./notion-conversion.md) |
| MCP connector (Claude, ChatGPT) | none | [mcp-connector.md](./mcp-connector.md) |
| Photo to deck | `/photo-to-deck` | [photo-to-deck.md](./photo-to-deck.md) |
| Limit wall and pricing | `/limit` `/pricing` | [limit-wall-and-pricing.md](./limit-wall-and-pricing.md) |
| Held decks and claims | `/account/claim` | [held-decks-and-claims.md](./held-decks-and-claims.md) |
| My decks | `/downloads` `/uploads` `/preview/apkg/:key` `/s/:token` | [my-decks.md](./my-decks.md) |
| Sign-up and login | `/login` `/register` `/auth/magic` `/forgot` `/users/r/:id` | [sign-up-and-login.md](./sign-up-and-login.md) |
| Ankify (Auto Sync) | `/ankify` `/ankify/setup` `/ankify/history` | [ankify.md](./ankify.md) |
| Mind maps | `/mindmaps` `/mindmaps/:id` | [mindmaps.md](./mindmaps.md) |
| Print and apkg to CSV | `/print` | [print-and-apkg-to-csv.md](./print-and-apkg-to-csv.md) |
| Image occlusion | `/image-occlusion` | [image-occlusion.md](./image-occlusion.md) |

## Not mapped

Routes the parity test accepts without a feature file. Move a route up into the table when its feature gets a file.

- `/favorites` — starred decks.
- `/chat` — chat assistant.
- `/debug` — diagnostics page.
- `/contact` — contact form.
- `/account` — account settings.
- `/settings` — account settings.
- `/account/email-change` — email change confirmation.
- `/delete-account` — account deletion; never drive it against shared data.
- `/unsubscribed` — email unsubscribe confirmation.
- `/ops` — ops console, including its nested tabs.
- `/about` — static page.
- `/app` — native app page.
- `/security` — static page.
- `/tokushoho` — legal page.
- `/status` — status page.
- `/whats-new` — changelog page.
- `/documentation` — docs index.
- `/documentation/*` — docs pages.
- `/templates` — card template gallery.
- `/templates/new` — template editor.
- `/templates/edit/:id` — template editor.
- `/notion-marketplace` — Notion marketplace page.

Routes under /dev/ are dev-only previews; the parity test skips them.
