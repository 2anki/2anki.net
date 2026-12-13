# Repos — route work to the right one

Read this before any native app, App Store, ASO, store metadata, StoreKit or Swift task, before touching `csv-to-apkg`, before changing a route or response the app calls, and before filing an issue whose work lands in another repo. Moved out of the always-loaded `CLAUDE.md` on 2026-12-11; `CLAUDE.md` keeps a one-line pointer.

This checkout (`2anki/server`) is the backend + web app. The **native iOS app is a separate repo**: `Laer-Smart/2anki.app` (Swift/Xcode project at `/Users/a/src/github.com/Laer-Smart/2anki`, with its own `.claude/agents/` trio and an `AppStore/` metadata dir). Match the checkout to the surface:

- **Native app / ASO / App Store listing / store metadata / StoreKit / Swift** → `2anki.app` repo and **its** agents (they have the app, the current listing, the screenshots, the feature set in front of them). Do NOT draft ASO or store copy from this server checkout — it's context-poor and the metadata PR lands over there.
- **Backend, web app, conversion pipeline, Notion/Stripe/Claude integrations, funnel instrumentation** → here in `2anki/server`.
- **Legacy sibling `2anki/csv-to-apkg`** (npm lib, local checkout at `../csv-to-apkg`): the server no longer uses it — CSV parses in-repo (`src/lib/parser/experimental/FallbackParser.ts`, `src/lib/csv/`) and apkg generation uses the vendored `create_deck/`. The standalone lib still reads this repo's `src/templates/` at runtime when used on its own.

A strategy issue may be *filed* in `2anki/server` for tracking (e.g. #3582 ASO, #3688 native) while the *work* executes in `2anki.app` — create/mirror the actionable issue in `2anki.app` and cross-link (`2anki/server#NNNN`). Open app issues with `gh issue create --repo Laer-Smart/2anki.app`.

## Changing a route or response the app calls

Use the local app checkout above if this machine has it; otherwise clone it with `gh repo clone Laer-Smart/2anki.app <scratchpad>/2anki.app -- --depth 1` (`gh` uses its HTTPS token; plain `git clone` over SSH fails on a machine without an SSH key). Search it for the route's path, and read what each caller does with the status and body. Why: a server security fix refused a request the app also used to check whether it was connected, which broke that feature for connected users.

If neither the checkout nor the clone works, this is not a stop: keep the status and body the app sees unchanged, and add an `iOS/Mac app callers: not read, clone failed (<the error>)` row to the PR's `## Who else this reaches`. When the change must alter them (a security fix that refuses a request that should be refused, say), make it anyway and name in that row which status or body changed for which requests.
