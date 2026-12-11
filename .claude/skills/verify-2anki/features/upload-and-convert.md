# Upload and convert

Drop a file, get an `.apkg` back. The same `UploadForm` (`web/src/pages/UploadPage/components/UploadForm/UploadForm.tsx`) renders on the home page, `/upload`, and every landing page that `LandingPage.tsx` renders without a `heroSlot` or `ctaHref`. Exceptions:

- `/convert/photo-to-anki` and `/convert/screenshot-to-anki` render `PhotoToDeckStart` instead (`IMAGE_PAGES` in `web/src/pages/ConvertLandingPage/ConvertLandingPage.tsx`); see photo-to-deck.md.
- `/convert/apkg-to-csv` renders `ApkgCsvExportForm` (see print-and-apkg-to-csv.md).
- `/anki-to-notion` renders only a link to `/register?source=/anki-to-notion` (`ctaHref` in `web/src/pages/LandingPage/copy/ankiToNotion.ts`).
- `/answers/:slug` renders `UploadForm` only when its config sets `uploadPrompt` (`AnswersPage.tsx`): 2 of the 17 configs in `answersConfig.ts`, `convert-notion-to-anki` and `chatgpt-to-anki`. `handwritten-notes-to-anki` sets `startsInPhotoToDeck` and renders `PhotoToDeckStart`; the rest have no upload form.

## Sub-features

- Local file upload: `.zip .html .md .pdf .docx .xlsx .pptx .csv .epub .opml .txt` plus picker-only types (`web/src/pages/UploadPage/helpers/getAcceptedContentTypes.ts`).
- Sample deck ("try a sample"): `POST /api/upload/sample`, built with `SAMPLE_DECK_CARD_OPTIONS` (`src/lib/upload/sampleDeck.ts`) so it shows every note type; the success panel adds `upload.form.sampleOptionsNote`.
- Dropbox and Google Drive pickers: `POST /api/upload/dropbox`, `POST /api/upload/google_drive` (signed in only).
- File-type gates before upload: Notion Markdown warning, unbundled Notion export, single HTML without images, reading formats (strings under `upload.validation.*` in `web/src/lib/i18n/locales/en/common.json`).
- Locked PDF retry: `POST /api/upload/retry-with-credential`.
- Claude preview for thin decks (`thin_deck_ai_offer` flag, `/api/upload/thin-deck-preview`) and the AI gift card (`ai_credits_gift` flag, `GET /api/ai/gift`).
- Over-limit outcomes: held deck (see held-decks-and-claims.md) or the limit wall (see limit-wall-and-pricing.md).

## How to get to it (user POV)

- Signed out: land on `/` (HomePage) or a landing page with the upload form, such as `/markdown-to-anki`, `/convert/pdf-to-anki` or `/answers/chatgpt-to-anki`, and drop a file on the dropzone. The photo, screenshot and handwritten-notes pages do not take a file; they send you to Photo to deck.
- Signed in: `/` redirects to `/upload` (`HomePage.tsx`). The sidebar row "Make flashcards" also goes to `/upload`.
- Picking a file submits it straight away; there is no separate convert button. The browser downloads the deck by itself and the panel says "Your deck is ready" with a "Download deck" button.

## Driving it with Playwright

Proven path (signed out, small markdown, both widths):

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs upload                       # fixtures/capitals.md on /upload, expects 3 notes
node .claude/skills/verify-2anki/scripts/drive.mjs upload path/to/file.html --route /markdown-to-anki --expect-notes 5
```

Selectors the recipe uses:

| Step | Selector |
| --- | --- |
| cookie banner | `getByRole('button', { name: 'Only necessary', exact: true })` |
| file input | `input#pakker[type="file"]` (name `pakker`, `multiple`, auto-submits on change) |
| Markdown gate | `getByRole('button', { name: 'Convert anyway', exact: true })` (`upload.validation.continue`) |
| upload request | `POST /api/upload/file`, multipart field `pakker` |
| auto download | hidden `a[aria-label="download link"]`, clicked by the form; catch it with `page.waitForEvent('download')` |
| success | `getByRole('button', { name: 'Download deck', exact: true })` (`upload.form.downloadDeck`), text "Your deck is ready" (`upload.form.deckReady`) |
| progress | `[data-testid="upload-progress"]`, `[data-testid="converting-file-line"]`, `[data-testid="free-cards-left"]` |

End state that proves it: the `POST /api/upload/file` response is 200 with `Content-Disposition: attachment`, the downloaded file is an `.apkg`, and `inspect-apkg.py` reads the expected notes out of it (`deck.json` in the evidence folder).

## Who reaches it

| Population | What happens | Decided in |
| --- | --- | --- |
| signed-out | Sync conversion, deck returned in the response body. Single eligible file capped at 21 cards (`cardLimit = ANONYMOUS_CARD_CAP`, `UploadService.ts:2724`); extra cards are held for sign-up (`holdDeckForSignup`), otherwise 302 to `/limit?kind=anonymous&cards=N` (`AnonymousCardCapError`, `UploadService.ts:2893`). In the `limit_wall_pass_first` pass-first arm the held response carries `passFirstArm` and the panel shows the pass-first gate (`AnonymousPartialGate.tsx`); the `/limit` redirect stays sign-up-first in both arms. | `src/services/UploadService.ts` (`handleUpload`, `handleSyncUpload`) |
| signed-out with expired cookie | Same as signed-out on the server; a prerendered landing page may still render the signed-in layout first (`data-auth="1"`). | `src/controllers/IndexController/sendIndex.ts`, `web/src/lib/sessionHint.ts` |
| held-deck claim after sign-up | Back on `/upload`, `UploadForm` posts `POST /api/upload/claim` and shows the claimed deck. | `HeldDeckClaimRedirect`, held-decks-and-claims.md |
| free | Sync conversion; the deck is also stored (`persistSyncDeck`) and the response carries `X-Download-Key`. | `UploadService.ts` |
| free over the limit | Single eligible file cut to the remaining allowance, rest held for the plan (`X-Held-For-Plan`); otherwise `MonthlyLimitError` redirects to `/limit?kind=card_count`. The `signed_in_wall_split` wall arm skips the cut. | `CheckMonthlyCardLimitUseCase`, `src/lib/upload/signedInWallArm.ts`, `web/src/lib/limits/monthlyLimitRefusal.ts` |
| throwaway email, not paying | A single eligible file is cut at a 21-card deck cap even with allowance left (`cardAllowanceFor` `deckCap`, applied at `UploadService.ts:2745`); while it binds, the wall split is not consulted. The cap binds only while 21 or more cards are left this month (`CheckMonthlyCardLimitUseCase.ts:22-23`); below that `deckCap` is null and the ordinary free rules apply, wall split included (`UploadService.ts:2752-2753`), so a throwaway account in the `wall` arm is refused, not cut. Over the limit, MCP callers also get the cap header (`UploadService.ts:2017`). | `CheckMonthlyCardLimitUseCase.ts:20-29`, `UploadService.ts:2745` |
| bought credit pack or AI-credit gift, not paying | Claude-card uploads take the credit-paid path: `creditsForUpload` (`UploadService.ts:1227`) sets `res.locals.boughtCredits` / `aiGift`, and Claude cards made on them are left out of the monthly count (`cardsCountedTowardMonth`), so they are delivered whatever the month's count. The gift needs the `ai_credits_gift` flag. Without credits a Claude upload builds with the standard parser. | `UploadService.ts:1227`, `src/lib/claude/aiCredits/creditPaidUpload/creditPaidUpload.ts` |
| paying / pass holder | No card check. Slow uploads or Claude-on uploads go async: 202 `{jobId}` and the web navigates to `/downloads?started=1`. Signed-out pass holders send `X-Pass-Token`; iOS-bought passes are `user_pass` rows like web ones. | `isPaying` (`src/lib/isPaying.ts`), `configureUserLocal.ts` |
| unproven email-matched subscriber | Free: the subscription row does not count until `payerAddressIsProven`. | `getIsSubscriber` (`AuthenticationService.ts:337-357`) |
| Auto Sync | Paying only through the subscriber rule (row on `linked_email`, or on a proven `email`); lifetime `patreon` is paying. | `getIsSubscriber`, `configureUserLocal.ts` |
| comp `ankify_access` only | Free: comp is not in `res.locals`. | `configureUserLocal.ts` |
| flags | `thin_deck_ai_offer` (preview offer), `ai_credits_gift` (gift card), `signed_in_wall_split`, `limit_wall_pass_first`. | `src/lib/featureFlags/` |
| MCP | `convert_to_deck` and a flat `create_deck` reuse the upload service with `res.locals.mcp_auth`; over-limit sets `X-Cards-Over-Limit`. A `create_deck` with subdecks is built by the connector's own builder (`buildSubdeckDeck`) and checks the card limit itself (see mcp-connector.md). | `src/services/mcp/McpToolsService.ts` |
| iOS | Same `POST /api/upload/file`, persisted source `app`. | `UploadService.ts` |

## Gotchas

- `RequireAllowedOrigin` on `POST /api/upload/file` answers 400 with no `Origin` header and 403 for an unknown origin; localhost is allowed only with `LOCAL_DEV` set (`src/lib/constants.ts`). A bare `curl` upload fails for that reason; drive through the browser.
- Every `.md` file shows the "Notion Markdown drops your toggles" gate first; the recipe clicks "Convert anyway". A run that never clicks it waits forever for `POST /api/upload/file`.
- The cookie banner covers the lower half of a 375px viewport; dismiss it before clicking.
- Deck building spawns `create_deck/create_deck.py`; a worktree has no `create_deck/venv`, so `verify.sh` points `PYTHON` at the main checkout's venv.
- The local `.env` has placeholder `SPACES_*` values. A signed-out upload of 21 cards or fewer still returns the deck because it is read from the local workspace, not storage. Over 21 cards the hold needs storage, so locally it falls to the `/limit?kind=anonymous` redirect. UNVERIFIED: not driven.
- Markdown with answers as indented paragraphs under bullets (`src/test/fixtures/simple-deck.md`) gave 0 cards through the browser (400 empty deck) on 2026-12-11; nested bullets (`fixtures/capitals.md`) gave 3. Cause not traced.
- Signed-in upload, async jobs and the Claude paths are UNVERIFIED here: the skill has no seeded user, and Claude costs money.
