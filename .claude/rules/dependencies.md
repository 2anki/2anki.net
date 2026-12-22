---
paths:
  - "**/package.json"
  - "pnpm-lock.yaml"
  - "pnpm-workspace.yaml"
  - ".nvmrc"
  - ".github/dependabot.yml"
  - "patches/**"
---

# Dependency rules

`pnpm` workspace (`pnpm-workspace.yaml`), Node engines pin `>=22.23.4`, matching `.nvmrc` and the CI setup action (`.github/actions/setup/action.yml`) — bump all three together. The web app is a sibling workspace under `web/`.

**Enforced by** names the check that fails on a violation, with `(partial: …)` when it covers part of the rule, or says `warn only`, `review only` or `none`. A new row names one; `scripts/rules-enforcers.py` lists what it refuses and runs in CI's `static` job.

| Requirement | Do instead | CWE | Enforced by |
| --- | --- | --- | --- |
| Do not run `npm install` or `yarn`. | `pnpm install` (or `pnpm --frozen-lockfile` in CI). Mixing managers corrupts the lockfile. | — | none |
| Do not edit `pnpm-lock.yaml` by hand. | Re-run `pnpm install` after changing `package.json`. | — | `.github/actions/setup/action.yml` (partial: `--frozen-lockfile` fails when lockfile and `package.json` disagree) |
| Do not bypass `pnpm.overrides`. | Pinned overrides exist for a reason: `path-to-regexp ≥ 8.4.0` (CVE), `picomatch ≥ 4.0.4`, `rollup ≥ 4.59.0`, `yaml ≥ 2.8.3`, and the rest of the keys under `pnpm.overrides` in `package.json` (that file is the full set). Lowering any of them silently re-opens the issue. | CWE-1395, CWE-937 | review only: pinned-override hold (`.claude/commands/batch-tasks/dependabot.md`) |
| Do not add a dep without checking transitive bloat. | `pnpm why <pkg>` first; if a small helper is enough, write it instead. | — | none |
| Do not `pnpm add` against the root for a web-only package. | `pnpm --filter 2anki-web add <pkg>` so it lands in the right workspace. | — | none |
| Do not introduce a new HTTP client. | Use `instrumentedAxios` from `services/observability/`. The SSRF guard, allowlist, and DNS pinning live there. | CWE-918 | none |
| Do not import `node-fetch` v2 in new code. | Native `fetch` (Node 22) or `instrumentedAxios`. The `@types/node-fetch` dep is legacy. | — | none |
| Do not pin Node version below `.nvmrc`. | Match `.nvmrc`, `engines.node` in `package.json` and `node-version` in `.github/actions/setup/action.yml`; bump all three together. | — | none |
| Do not commit a dep that requires a build step beyond `onlyBuiltDependencies`. | Allowlisted: `better-sqlite3`. Anything else triggers a pnpm warning and a security review. | CWE-829 | warn only: pnpm `onlyBuiltDependencies` (`package.json`) |
| Do not skip the lockfile in CI. | `--frozen-lockfile` is mandatory on CI; mismatch must fail the build, not be papered over. | CWE-829 | `.github/actions/setup/action.yml` (partial: `--frozen-lockfile`; nothing fails if the flag is removed) |
| Do not import a Notion / Stripe / Anthropic / SendGrid SDK without using the project's wrapper. | NotionAPIWrapper, StripeController helpers, the Claude lib, EmailService — wrappers exist so the SSRF guard, retries, and observability instrument every call. | — | none |
| Do not build a capability the third-party platform already provides. | Before speccing or building anything layered on Stripe / SendGrid / Notion / AWS / Anthropic — dunning/failed-payment emails, payment retries, card-update pages, expiring-card notices, bounce/complaint handling, subscription lifecycle emails, webhooks the platform auto-sends — **verify the platform does not already do it**: read its dashboard settings AND its docs, and put the evidence in the spec. An unverified "the platform doesn't do X" premise is a scope error, not a detail. (2026-07-14: a custom failed-payment dunning email was fully specced + an implementation started before anyone checked Stripe — Stripe Revenue Recovery already sends the card-fail email, runs Smart Retries, and sends expiring-card emails; the whole build was redundant and closed. The spec's "Stripe's retry emails are off for this account" was assumed, never verified.) | — | none |
| Do not add a runtime dep for a one-off devtime task. | Put it in `devDependencies` or write a script under `scripts/`. | — | none |
| Do not silence `dependabot` PRs by closing them. | Triage: merge if green, comment with the reason if held. The dependabot workflows expect closure via merge or label. | — | review only: dependabot batch (`.claude/commands/batch-tasks/dependabot.md`) |
| Do not assume a dep bump is CommonJS-safe **at runtime**. The test suite (Vitest) loads ESM-only packages fine, but prod runs the CommonJS `tsc` output, so an ESM-only package reaches prod through `require(esm)`. Node 22.20 supports that by default, except for a module graph using top-level `await`, which throws `ERR_REQUIRE_ASYNC_MODULE` at boot. | Before merging a bump that makes a runtime dep (or its transitive dep) ESM-only, `tsc -p .` and `node -e "require('./<compiled module that imports it>')"` against the build. After deploy, read the pm2 error log for `ERR_REQUIRE_*`. | — | `.github/workflows/deploy.2anki.net.yml` (partial: after merge, a boot failure fails the deploy) |
| Do not merge a dependency PR whose server `test` check did not RUN — SKIPPED, CANCELLED, or absent is not green, no matter how green the rest of the rollup looks. Checks are also **stale**: a PR that sat open across a workflow change keeps check runs made under the OLD workflow definition. 2026-08-06: the markdown-it 15 bump (#3987) carried a `test: SKIPPED` from before #4000 removed the dependabot skip-condition; the suite (which would have crashed instantly on `md.utils.assign`) never ran, the merge deployed, and prod crashlooped to a 502. | Before merging any PR touching `package.json`/`pnpm-lock.yaml`, confirm a `test` check concluded SUCCESS on the head SHA (`check-merge-status.py` now enforces this). If the test check is SKIPPED or the PR predates a CI workflow change, re-run CI first: `gh run rerun <id>` or comment `@dependabot rebase`. | — | `.claude/hooks/check-merge-status.py` (partial: agent merges only; a GitHub UI merge is unchecked) |
| Do not merge a **major** bump of a runtime dependency on CI green alone, and do not rely on `/check` as the verification — `/check` runs tsc/typecheck/vitest/lint but NOT the server suite, and `tsc` cannot see a runtime API removal inside an untyped JS plugin (markdown-it 15 removed `md.utils.assign`; `markdown-it-multimd-table` calls it at module load; typecheck stayed green while the process died at boot). | For major runtime bumps: read the changelog for removed APIs, run the full server suite locally (`pnpm test` — module-load crashes surface as instant suite failures), and grep for plugins/wrappers of the bumped package that may lag it. The `/batch dependabot` decision matrix routes majors through exactly these checks before `/ship` — hand-merging a dependabot major without that verification is the 2026-08-06 outage replayed. | — | review only: major-bump rows (`.claude/commands/batch-tasks/dependabot.md`) |

## Update rhythm

- Dependabot PRs land weekly (grouped minors/patches per `.github/dependabot.yml`; majors arrive as individual PRs). There is no auto-merge workflow — every merge is a decision. Use `/batch dependabot` for batches; its decision matrix (green bumps ship through `/ship` after the checks for their level, a red caused by our own code against a documented API change is fixed on a branch of ours that carries the bump, a red caused by the package itself goes to `needs-review` after one flake rerun, as do the dependency-hold checks) applies to hand-merges too.
- Major bumps need the major-bump checks before `/ship` — read the changelog for removed APIs, run the full server suite (`pnpm test`, not just `/check`), sanity-test the conversion path, and attach the suite output to the `/ship` review brief.
- Drop unused deps quarterly with `/dead-code-auditor` (sub-agent) or `pnpm dlx depcheck`.

## Patched and extended dependencies

- **@testing-library/jest-dom** is patched (`pnpm.patchedDependencies`, `patches/@testing-library__jest-dom.patch`) with upstream testing-library/jest-dom#742 so its `types/vitest.d.ts` augments Vitest 5's `Assertion<R, T>` interface; without it the web `typecheck` fails with ~1800 `Property 'toBeInTheDocument' does not exist` errors. The augmentation only loads because `web/src/setupDomTests.ts` imports `@testing-library/jest-dom/vitest` (Vitest 5 dropped the `jest.Matchers` linkage the plain import relied on under Vitest 4). Drop the patch when a jest-dom release includes #742.

- **dependency-cruiser** gets its own TypeScript 6 through `pnpm.packageExtensions` in `package.json`. dependency-cruiser 18 supports `typescript >=2.0.0 <7.0.0`, and the repo runs TypeScript 7, so without the extension it prints `missing-tsc-transpiler`, cruises 0 modules and exits 0 (#5048). `scripts/arch.sh` fails that run. Drop the extension when a dependency-cruiser release supports TypeScript 7.

- **mammoth** has its private XML reader replaced while the app runs. `readMammothXmlWithoutDom` in `src/infrastracture/adapters/fileConversion/officeXmlTreeReader.ts` loads mammoth's `lib/xml` and its own `@xmldom/xmldom`, then swaps `xml.readString` for a reader that builds mammoth's tree without a DOM (falling back to the original reader for a DTD, a parse error or any shape it does not handle). Every mammoth or `@xmldom/xmldom` bump must diff mammoth's `lib/xml/reader.js` and `lib/xml/xmldom.js`, since a hardening there (a DOCTYPE refusal, a depth limit) is skipped for every input the swapped reader accepts, and must run `officeXmlTreeReader.test.ts` (output identity against the original reader, and that the reader is found), `officeXmlTreeReaderFallback.test.ts` (hostile DTDs, mammoth's files moved) and `convertDocxToHTMLMemory.test.ts` (mammoth still reads through `xml.readString`).

## Held bumps — do not retry without clearing the blocker

None at the moment. The sanitize-html hold (ESM-only `htmlparser2@12`, #4002/#4025) cleared once the server suite moved to Vitest (#4695).

Every entry here MUST have a matching `ignore` in `.github/dependabot.yml` (and vice versa — remove both together when a hold clears). The ledger is the why; the ignore is the enforcement. A hold without an ignore resurfaces in the next grouped PR with the held bump buried among safe ones (#4025).
