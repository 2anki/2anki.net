# Repository instructions

This repository is the 2anki.net Express and TypeScript server. The sibling `web/` workspace contains the frontend. The product goal is to make creating clean Anki flashcards from study material simple, fast, and beautiful.

## Start here

- Read `README.md`, `CONTRIBUTING.md`, and the relevant feature documentation before making a change.
- Each source layer has additional guidance in `src/{routes,controllers,usecases,services,data_layer}/CLAUDE.md`. These files contain project architecture rules and apply regardless of which coding assistant you use.
- For feature-specific behavior, consult the corresponding `FEATURE.md` and `Documentation/` pages. Read `VOICE.md` before changing user-facing copy and `DESIGN.md` before changing product UI.
- `CLAUDE.md` and `.claude/` remain the Claude-specific setup. Use their technical documentation when relevant, but do not assume Claude slash commands, hooks, memory, or subagent definitions are available in Codex or ChatGPT.

## Development

- Use Node `>=22.23.4` and `pnpm@10.18.2`; do not use npm or yarn.
- Install dependencies with `pnpm install`. Start both workspaces with `pnpm dev`, or only the server with `pnpm dev:server`.
- Run a focused test with `pnpm test <path>` (do not insert `--` before the path). The project uses Vitest and colocates `*.test.ts` files with their source.
- Useful checks: `pnpm typecheck`, `pnpm arch`, `pnpm lint`, and `pnpm format:check`.
- TypeScript scripts run with `pnpm exec tsx <script>`.
- If working in a fresh git worktree, run `scripts/worktree-setup.sh` before checks or development.

## Architecture and implementation

- Keep the normal dependency flow: routes wire paths and middleware; controllers handle HTTP; use cases orchestrate business logic; services contain reusable domain behavior; repositories in `src/data_layer/` own database access.
- Do not import Knex outside `src/data_layer/`. Do not edit `src/data_layer/public/` by hand; regenerate its Kanel types after applying schema migrations.
- Add or update tests for behavior changes. Prefer tests at the route or use case boundary and mock external systems, not internal collaborators. Never delete or weaken tests just to make checks pass.
- Treat user input as untrusted. Use parameterized database queries, validate uploaded files and archive entries, sanitize rendered HTML, verify webhook signatures, and route outbound user-provided URLs through the existing SSRF protection. Never expose secrets, credentials, or sensitive production data in code, fixtures, logs, commits, or local notes.
- User-facing changes should follow the existing localization and copy patterns. Check the applicable docs for locale parity, changelog entries, and analytics events.
- Keep changes scoped to the request. Do not change an existing hook, CI gate, security check, or dependency policy unless the request explicitly calls for it.

## Before finishing

- Run the focused tests and checks relevant to the changed files, and report exactly what passed or was not run.
- Review the diff for accidental changes, generated files, debug output, and sensitive data.
- Do not claim a production change, deployment, or external action succeeded without checking its actual result. Use documented project procedures for production operations.
