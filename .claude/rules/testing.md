# Testing rules

Vitest (`vitest.config.mts`, globals on, `pool: forks`), `*.test.ts(x)` colocated next to source. `pnpm test <path>` to scope to a single file. Outside-in by default — exercise the use case from the route or controller boundary, not the leaves.

**Enforced by** names the check that fails on a violation, with `(partial: …)` when it covers part of the rule, or says `warn only`, `review only` or `none`. A new row names one; `scripts/rules-enforcers.py` lists what it refuses and runs in CI's `static` job.

| Requirement | Do instead | CWE | Enforced by |
| --- | --- | --- | --- |
| Do not mock internal services, repositories, or use cases just to make a test "easier". | Mock only at the external edge: HTTP (`axios`, `fetch`), Notion/Claude/Stripe SDKs, SendGrid, AWS, the filesystem when slow. Internal collaborators run for real. | — | review only: engineering reviewer (`.claude/commands/review-pr.md`) |
| Do not write a test that asserts only "did not throw". | Assert observable output: returned value, repository state, response body, side-effect call args. | — | none |
| Do not use `expect(...).toBeTruthy()` / `toBeFalsy()` on values that have a real shape. | Match the value: `toEqual({ ... })`, `toBe(0)`, `toMatchObject({ ... })`. Truthy/falsy hide regressions to neighbouring states. | CWE-754 | none |
| Do not commit `.only` / unconditional `.skip` / `xit` / `xdescribe`. The env-gated integration idiom `(RUN_INTEGRATION ? describe : describe.skip)` is the sanctioned exception (it is how NOTION_KEY-gated suites work). | Re-enable before commit; the suite is the contract. Use `--testNamePattern` while iterating. | — | `.github/workflows/server.yml`, `.github/workflows/web.yml` (partial: `.only` fails under CI); `.skip`, `xit`, `xdescribe` warn only: `.claude/hooks/stop-test-coverage.py` |
| Do not assert on the literal `Error.message` text from third-party libs. | Assert on the error class or your own coded error. Library messages drift between versions. | — | none |
| Do not write a test that depends on wall-clock time, current date, or `Math.random`. | Inject a clock/seed; use `vi.useFakeTimers()` and `vi.setSystemTime()`. | CWE-330 | none |
| Do not skip the failing-test step when fixing a bug. | Reproduce the bug as a failing test first, watch it fail for the right reason, then fix. | — | none |
| Do not call out to the network from a test (Notion, Stripe, Anthropic, Patreon, AWS). | Stub the SDK or `axios` at the module boundary; gate any genuine integration test behind `process.env.NOTION_KEY` like CI does. | — | `src/test/blockOutboundNetwork.ts` (partial: server suite only) |
| Do not write a single test that asserts five unrelated things. | One behaviour per `it`; share setup via `beforeEach` or a builder. | — | none |
| Do not delete a test to make CI green. | Either fix the underlying code or, if the test was wrong, replace it with one that covers the real contract — explain in the commit body. | — | none |
| Do not add a new public function/route/use case without a test in the same PR. | The Stop hook flags untested new sources; add the `*.test.ts` next to it. | — | `.claude/hooks/stop-test-coverage.py` (partial: new files, agent stop only); engineering reviewer (`.claude/commands/review-pr.md`) |
| Do not assert on JSON snapshot blobs that include timestamps, IDs, or ordering. | Match shape with `toMatchObject` or normalize before snapshotting. | — | none |
| Do not write tests that share mutable module state across files. | Reset registries/singletons in `beforeEach`; prefer dependency injection over module-level state. | CWE-362 | none |
| Do not "cover" a repository method that builds raw SQL (`knex.raw`, `groupByRaw`, `countDistinct(raw(...))`) only through mocked-repo tests. They never execute SQL, so invalid SQL ships green and 500s in prod (e.g. an alias placed inside `count(distinct … as x)` — see the pricing A/B funnel incident). | Add a test that asserts on the **generated SQL**: build the query with a real Postgres-dialect knex (`knex({ client: 'pg' })`, no connection), capture `qb.toString()`, and assert the SQL shape. A sqlite integration test can't substitute — it won't reproduce PG-only syntax (`::text`, `props->>`). | CWE-89 | none |
| Do not report a branch green off **targeted** suite runs after touching shared parser/multi-consumer code (`DeckParser`, `BlockHandler`, `Note`, induction helpers, exporters). The regression lives in a distant suite the targeted run skipped — the #3908 cloze mangle passed every targeted suite locally and failed `DeckParser.test.ts` on CI. | Push after the targeted runs, the packaged-deck tests and the other local checks (`.claude/agents/engineer.md` step 9), and let CI run both full suites; do not run them locally first. CI sets `SKIP_CREATE_DECK`, so it skips the packaged-deck tests: a green CI run says nothing about them, and the claim says whether they passed locally. Call the branch green only when CI's full server and web suites passed on the pushed head, and name that CI run in the claim. Until then say "targeted tests pass, CI pending". | — | `.claude/hooks/check-merge-status.py` (partial: a merge waits for the full CI suites) |

## Conventions

- Test file name: `<source>.test.ts` next to `<source>.ts` (already enforced by the `include` globs in `vitest.config.mts`).
- Coverage is collected from `src/**`; `src/templates/**`, `src/migrations/**`, and `src/test/fixtures/**` are excluded — don't add logic there.
- For multi-case behaviour use `it.each([...])` rather than copy-pasted `it` blocks.
- When a test is slow because of real I/O, ask whether the I/O belongs in that layer at all.
