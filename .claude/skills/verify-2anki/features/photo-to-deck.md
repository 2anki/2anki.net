# Photo to deck

Take or pick photos of notes or a textbook page; Claude reads each photo and 2anki returns a deck.

## Sub-features

- Camera capture and multi-photo pick or drop; HEIC is decoded in the browser.
- Mode `generative` (default) or `verbatim`, card density, include the source image, multiple-choice questions (paying only).
- One `POST /api/image-occlusion/photo-to-deck` per photo with JSON `{imageBase64, mediaType, deckName, width, height, includeSourceImage, density, mode, mcqEnabled, source: 'web', clarify: '1', language}` plus `choice`/`instruction` once a choice is picked; the response is the `.apkg`, downloaded as a blob.
- Clarify (`executeOrOfferChoices` in `PhotoToFlashcardsUseCase.ts`): with `clarify=1` and no `choice`/`instruction`, a generative photo that yields zero cards gets one extra read call (`max_tokens` 2048, inside `withAiBudget`) and a 200 JSON `{status: 'needs_choice', seen, extractedText, nothingToStudy, suggestedOptionId, options}` with up to four options from the closed set in `photoOptions.ts`. The web always sends `clarify: '1'` and shows `PhotoChoiceView`; a `diagram` option links to `/image-occlusion`. A failed read falls back to the 422 `no_cards_generated`.
- Directed build: `choice` (comma-separated option ids) and/or `instruction` (at most 500 characters, else 400) build a deck in generative mode whatever `mode` says; `language` is an optional BCP-47 tag for the option text.

## How to get to it (user POV)

- Sidebar "Photo to deck", the home page formats list (`HomeFormats.tsx`) and the upload page's explore card (`ExploreCard.tsx`) link to `/photo-to-deck`.
- Landing entries `/convert/photo-to-anki`, `/convert/screenshot-to-anki` and `/answers/handwritten-notes-to-anki` render `PhotoToDeckStart` (`web/src/components/PhotoToDeckStart/PhotoToDeckStart.tsx`). Signed in, its button goes to `/photo-to-deck`; signed out, to `/register?source=<page>&redirect=/photo-to-deck`. Each click logs `photo_landing_start_clicked {path, signed_in}`. Until the session loads it trusts `hasSessionHint()`, so an expired cookie shows "Open Photo to Deck" first and then flips to the sign-up button.
- Credit pack checkout from this page (`BuyCreditsButton` with `source="credits_photo"`, shown with a 402 credits error and in `PhotoChoiceView`) returns to `/photo-to-deck?credits=added`, which shows the confirmation and strips the parameter.
- Signed out, the route redirects to `/login?redirect=%2Fphoto-to-deck`.
- On the page (`web/src/pages/PhotoToFlashcardsPage/PhotoToFlashcardsPage.tsx`, strings under `photo.*` in `web/src/lib/i18n/locales/en/tools.json`): "Take a photo" or pick files, then "Get cards". While it works the button reads "Reading your photo". The URL does not change.

## Driving it with Playwright

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /photo-to-deck   # signed out: lands on /login?redirect=%2Fphoto-to-deck
```

Signed in (UNVERIFIED, every photo is a paid Claude call):

| Step | Selector or call |
| --- | --- |
| pick photos | `input#photo-file-input` (multiple, hidden); camera `input#photo-camera-input` |
| convert | `getByRole('button', { name: 'Get cards' })` |
| request | `POST /api/image-occlusion/photo-to-deck` per photo |
| result | a `download` event for `<deck name>.apkg` |

## Who reaches it

| Population | What happens | Decided in |
| --- | --- | --- |
| signed-out or expired cookie | Web: login redirect. API: `RequireAuthentication` 401. | `web/src/App.tsx`, `src/routes/ImageOcclusionRouter.ts` |
| free | 5 photos a month (`FREE_PHOTO_QUOTA_PER_MONTH`, counted from `vision_photo_converted` events); over it the API answers 429 `{used, limit}`. | `generateCards` in `PhotoToFlashcardsUseCase` |
| free, clarify read | 5 reads a month (`FREE_PHOTO_READS_PER_MONTH`, an alias of the photo quota). `FreePhotoReadAllowance.tryReserve` takes a per-account lock and reserves max(in-process count, persisted `photo_options_offered` + `photo_options_read_failed` rows) + 1. The slot is released only when `withAiBudget` refuses with `AiCreditsExhaustedError` before the model call; any other failure keeps it. With no slot left it logs `photo_options_read` with outcome `free_reads_used` and answers the ordinary 422. Lock and count are per process, so two processes in a blue-green cutover can together allow up to 10. If counting the persisted rows fails, there is no slot and the answer is the 422 (fails closed). | `reserveRead`, `readPhotoOrReleaseSlot` in `PhotoToFlashcardsUseCase`; `FreePhotoReadAllowance.ts` |
| paying, clarify read | No read cap (`UNCAPPED_READ`). | `reserveRead` |
| throwaway email, not paying, no bought credits | No free photos: 429 with code `disposable_email` (`used`, `limit` 0) before the photo is read; logs `photo_free_terms_refused`. Both reads fail open. The check is the first step of `generateCards`, which `executeOrOfferChoices` runs before any clarify read, so this account gets the 429 before any model call or read reservation. | `losesFreePhotos` in `PhotoToFlashcardsUseCase` |
| throwaway email with a bought credit pack | Past the throwaway refusal (`boughtCreditsCover`), then the same 5-a-month photo cap and 5-a-month read cap as any free account. | `losesFreePhotos`, `generateCards`, `reserveRead` |
| free with a bought credit pack or AI-credit gift | Still free: the 5-a-month cap applies to everyone not paying (the quota check in `generateCards`). A gift does not pay for photos: `withAiBudget(userId)` builds a subject with `aiGift` null and `boughtCredits` false (`src/lib/claude/aiSpendGuard.ts:115-116`). | `PhotoToFlashcardsUseCase`, `aiSpendGuard.ts` |
| paying / pass holder | No photo quota; MCQ option available. Includes passes bought in iOS (`user_pass`). | `isPaying` in the controller and use case |
| unproven email-matched subscriber | Free quota: the row does not count until `payerAddressIsProven`. | `getIsSubscriber` (`AuthenticationService.ts:337-357`) |
| Auto Sync | Paying only through the subscriber rule (row on `linked_email` or a proven `email`) or `patreon`. The route documents a 403 "Ankify access required" but nothing raises it. | `getIsSubscriber`, `src/controllers/PhotoToFlashcardsController.ts` |
| comp `ankify_access` only | Free quota. | `configureUserLocal.ts` |
| AI budget | Each call is wrapped in `withAiBudget`; the web handles a 402. How `AiCreditsExhaustedError` maps to a status is UNVERIFIED. | `PhotoToFlashcardsUseCase` |
| experiment arms | None: neither the controller nor the use case reads a flag or an arm. | `PhotoToFlashcardsController.ts`, `PhotoToFlashcardsUseCase.ts` |
| landing visitors | Signed-out visitors to the three photo landing entries reach `/register` with `redirect=/photo-to-deck`, then the free rows above. | `PhotoToDeckStart.tsx` |
| iOS and macOS | Same route; `source` maps to separate usage surfaces. The controller accepts `clarify=1` from any source, but only the web is known to send it. | `PhotoToFlashcardsController` |
| MCP | `photo_to_deck` tool reuses the same use case through `generateCards`, never `executeOrOfferChoices`, so it gets no clarify read and no `needs_choice`. A single image dropped on the upload page goes through `execute` in `UploadService.ts` and gets none either. | `McpToolsService.ts:820-821`, `McpServerFactory.ts:964-974` |

## Gotchas

- Needs `ANTHROPIC_API_KEY`, and each photo costs money (model `claude-sonnet-5`, `max_tokens` 8192, one retry at 16384 on truncation). Never drive it in a loop.
- The JSON body limit on this route is 20 MB.
- The deck is built by the same Python `create_deck` spawn as uploads.
- Only the signed-out redirect was driven by this skill.
- A clarify read is a second paid call on the same photo. To see `needs_choice`, the first generative pass must return zero cards; there is no way to force it locally without a real photo and a key.
