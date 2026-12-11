# Print and apkg to CSV

Two tools that take an existing Anki deck: print it as a PDF (`/print`) or export its notes as CSV (`/convert/apkg-to-csv`).

## Sub-features

- Print preview `POST /api/apkg/pdf/preview` (rate limited, never counted) and full PDF `POST /api/apkg/pdf` (multipart field `file`), both in `src/routes/ApkgRouter.ts`; paper size, orientation (`portrait`, `landscape`) and margins (`narrow`, `normal`, `wide`).
- apkg to CSV `POST /api/apkg/csv` (field `file`, optional `deck_entry`), `RequireAllowedOrigin` plus an IP rate limit of 20.

## How to get to it (user POV)

- Print: header "Print Decks", sidebar and the home formats list link to `/print`. The page (`PrintForm.tsx`, strings under `print.*` in `web/src/lib/i18n/locales/en/tools.json`) has the dropzone "Drop an Anki deck (.apkg) here" / "Select file", the layout selects and "Download the full PDF" with the note "Uses your 1 free PDF this month"; done text "Your flashcards as a PDF".
- CSV: `/convert/apkg-to-csv` renders `ConvertLandingPage` with `ApkgCsvExportForm` as the hero (form aria-label "Export .apkg to CSV", buttons "Choose .apkg file" and "Export to CSV").

## Driving it with Playwright

```bash
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /print
node .claude/skills/verify-2anki/scripts/drive.mjs smoke /convert/apkg-to-csv
```

A CSV export can reuse the deck the upload recipe leaves in the evidence folder (UNVERIFIED): `page.getByRole('form', { name: 'Export .apkg to CSV' }).locator('input[type=file]').setInputFiles(<deck.apkg>)`, click "Export to CSV", expect `POST /api/apkg/csv` 200 and a `download` event.

## Who reaches it

| Population | Print | CSV | Decided in |
| --- | --- | --- | --- |
| signed-out | Page renders; both print APIs need an owner (401). | Up to 21 notes; more answers `requires_account`. | `src/routes/middleware/PrintQuotaMiddleware.ts`, `ApkgController` and `ExportApkgToCsvUseCase` |
| free | 1 full PDF a month (`MONTHLY_PRINT_LIMIT`), then 402; usage counted on a 200 finish. `freePrintAvailable` in `getLocals` tells the web. | Up to 100 notes. | `CheckMonthlyPrintLimitUseCase`, `UsersControllers.ts` |
| paying / pass holder | No print quota. | Unlimited. | `isPaying` in `printQuotaMiddleware`, `ApkgController` |
| Auto Sync | Paying only through the subscriber rule (row on `linked_email` or a proven `email`). | Same. | `getIsSubscriber` |
| comp `ankify_access` only / unproven email-matched subscriber | Free quota. | Free cap. | `configureUserLocal.ts`, `getIsSubscriber` |
| expired cookie | Print APIs 401. | Treated as signed out: 21 notes. | `RequireAuthentication` on `POST /api/apkg/pdf` |
| throwaway email / credit pack / AI-credit gift | No rule of their own. | No rule of their own. | no reference in `ApkgController` or `CheckMonthlyPrintLimitUseCase` |
| flags / MCP / iOS | None found. | None found. | |

## Gotchas

- PDF rendering uses headless Chrome (`PdfRenderService.ts`) behind a concurrent-render cap; expect seconds, not milliseconds.
- `POST /api/apkg/csv` refuses requests without an allowed `Origin`, so drive it from the browser.
- Neither tool was driven past the smoke pages by this skill.
