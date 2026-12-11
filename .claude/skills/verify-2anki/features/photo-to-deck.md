# Photo to deck

Take or pick photos of notes or a textbook page; Claude reads each photo and 2anki returns a deck.

## Sub-features

- Camera capture and multi-photo pick or drop; HEIC is decoded in the browser.
- Mode `generate` or `copy`, card density, include the source image, multiple-choice questions (paying only).
- One `POST /api/image-occlusion/photo-to-deck` per photo with JSON `{imageBase64, mediaType, deckName, width, height, includeSourceImage, density, mode, mcqEnabled, source: 'web'}`; the response is the `.apkg`, downloaded as a blob.

## How to get to it (user POV)

- Sidebar "Photo to deck", the home page formats list (`HomeFormats.tsx`) and the upload page's explore card (`ExploreCard.tsx`) link to `/photo-to-deck`.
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
| free | 5 photos a month (`FREE_PHOTO_QUOTA_PER_MONTH`, counted from `vision_photo_converted` events); over it the API answers 429 `{used, limit}`. | `PhotoToFlashcardsUseCase` |
| throwaway email, not paying, no bought credits | No free photos: 429 with code `disposable_email` (`used`, `limit` 0) before the photo is read; logs `photo_free_terms_refused`. Both reads fail open. | `losesFreePhotos` in `PhotoToFlashcardsUseCase` |
| throwaway email with a bought credit pack | Past the throwaway refusal (`boughtCreditsCover`), then the same 5-a-month cap as any free account. | `losesFreePhotos`, `PhotoToFlashcardsUseCase.ts:697-706` |
| free with a bought credit pack or AI-credit gift | Still free: the 5-a-month cap applies to everyone not paying (`PhotoToFlashcardsUseCase.ts:697-706`). A gift does not pay for photos: `withAiBudget(userId)` builds a subject with `aiGift` null and `boughtCredits` false (`src/lib/claude/aiSpendGuard.ts:115-116`). | `PhotoToFlashcardsUseCase`, `aiSpendGuard.ts` |
| paying / pass holder | No photo quota; MCQ option available. Includes passes bought in iOS (`user_pass`). | `isPaying` in the controller and use case |
| unproven email-matched subscriber | Free quota: the row does not count until `payerAddressIsProven`. | `getIsSubscriber` (`AuthenticationService.ts:337-357`) |
| Auto Sync | Paying only through the subscriber rule (row on `linked_email` or a proven `email`) or `patreon`. The route documents a 403 "Ankify access required" but nothing raises it. | `getIsSubscriber`, `src/controllers/PhotoToFlashcardsController.ts` |
| comp `ankify_access` only | Free quota. | `configureUserLocal.ts` |
| AI budget | Each call is wrapped in `withAiBudget`; the web handles a 402. How `AiCreditsExhaustedError` maps to a status is UNVERIFIED. | `PhotoToFlashcardsUseCase` |
| experiment arms | None: neither the controller nor the use case reads a flag or an arm. | `PhotoToFlashcardsController.ts`, `PhotoToFlashcardsUseCase.ts` |
| iOS and macOS | Same route; `source` maps to separate usage surfaces. | `PhotoToFlashcardsController` |
| MCP | `photo_to_deck` tool reuses the same use case. | `McpToolsService.ts:820-821`, `McpServerFactory.ts:964-974` |

## Gotchas

- Needs `ANTHROPIC_API_KEY`, and each photo costs money (model `claude-sonnet-5`, `max_tokens` 8192, one retry at 16384 on truncation). Never drive it in a loop.
- The JSON body limit on this route is 20 MB.
- The deck is built by the same Python `create_deck` spawn as uploads.
- Only the signed-out redirect was driven by this skill.
