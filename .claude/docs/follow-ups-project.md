# Dated follow-ups and owner steps go in the private repo and project

Two kinds of follow-up are **issues in the private repo `Laer-Smart/follow-ups`, added to the private Lær Smart Follow-ups project** (https://github.com/orgs/Laer-Smart/projects/4). They are never draft items and never issues in the public `2anki/server`:

- **Reads**: adoption reviews, T+30 keep-or-remove reads, "Read (by <date>)" metric checks, Search Console reads, the day-1 and day-2 spend reads after a model swap (`.claude/docs/prod-ops.md`), and any other dated look-it-up check.
- **Owner steps**: anything only Alexander can do (a prod secret, a Stripe, Google or App Store dashboard setting, a directory submission, a decision). Name a secret by its variable, never paste its value. These used to be `Needs you` issues. Still ask him in the chat as `/ship` says; the item is what keeps the step from being lost once the chat ends.

Why: the repo is public. Reads carry business numbers, baselines, funnel rates and keep/kill reasoning, and "Memory & sensitive data" in `CLAUDE.md` keeps those out of the repo. Both kinds also crowded the issue list: on 2026-10-27, 18 of 33 open issues were reads or owner steps, not work, and all were moved to the project.

`.claude/hooks/check-follow-up-issue.py` blocks `gh issue create` (and `gh api …/issues`) when the title reads as an adoption review, a `T+N` or `Review:` read, a dated read, a keep-or-remove verdict, `Needs you` or `Decide:`. A title with a code-work prefix (`fix:`, `feat:`, `docs:`, …) passes; `chore:` does not. A single `gh issue create --repo Laer-Smart/follow-ups ...`, alone in the call, passes with any title, as long as the command has none of `{ } * ? [ ] ~ $ #`, a backslash, a backtick, a tab or a carriage return (bash and the hook would read it differently, so the pass fails closed; put the body in `--body-file` and keep the call on one line); `gh api` to that repo does not pass.

Real work (a bug, a feature, a code change a read decided on) still gets a GitHub issue. A read whose verdict needs a code change (a removal, a revert, a fix) files a GitHub issue for that work, without the private numbers.

`.claude/rules/support-confidentiality.md` still applies inside the project: numeric user IDs only, no reporter names, emails, filenames or deck titles. A private project can be shared or made public later.

## A keep-or-remove rule needs the right denominator

Moved here from `CLAUDE.md` "Surface lifecycle" on 2026-12-11; that section keeps the one-line rule and points here.

**A T+30 threshold is only as good as its denominator, and a wrong one does not fail loudly.** Before a keep/kill rule is written down, the review item must state:

- **The reachable population** — who could physically have used this surface, and the query that counts them. Not "conversions" unless the surface exists on every conversion. The 2026-09-29 conversion-report review was written against every conversion on the site for a surface that only exists on the Notion path: 93% of that denominator could never have opened it, and the rule as written read 1.7% and said remove, where the reachable denominator read 28.1% and said keep.
- **A power check on any support- or email-volume condition.** A theme running below roughly 20 threads per window cannot show a 30% move; such a condition can be neither satisfied nor falsified and does not belong in the rule.
- **Whether the usage event can see passive use.** An event that fires only on change cannot observe anyone relying on a saved non-default, so it undercounts by construction. A surface whose signal only sees deliberate changes needs a second, server-side one before its T+30 read means anything.

Silence is removal, so a denominator that is too wide deletes working surfaces on the strength of a confident wrong number.

## Fields

Every item sets Status, Area, Owner, Priority and, when there is a date, Due:

| Field | Value |
| --- | --- |
| Status | `Todo` for a read or a step that is waiting for its date; `Needs you` when Alexander has to act or decide now, and for nothing else (a past event, or a step an agent owns, is `Todo` with Owner `Claude`); `Done` once the read is taken and its verdict acted on, or the owner step is done. `Backlog`, `Ready for Claude` and `In Progress` are his to set when he hands work to an agent, except that an agent sets `In Progress` on the card it is building, and hands an unfinished one back to `Ready for Claude` ("Agent work on the board" below) |
| Priority | `High` when production is broken or money is being lost, `Medium` by default, `Low` for a nice-to-have |
| Area | the surface it is about: `2anki web`, `2anki app`, `Google Ads`, `Distribution`, `Other apps`, `TubeHabit`, `Company` |
| Owner | `Claude` for a read an agent can run; `Alexander` for an owner step or a read only he can open (a Google Ads or Search Console dashboard); `Other agent` for work handed to an agent in another repo or session |
| Due | the read date or the external deadline; every dated read gets one |

Titles carry no business figures (the daily-errors email lists them). Put the read date in the title too (`Adoption review (by 2026-11-24): <surface>, keep or remove`) so the board sorts at a glance. An adoption review's body states the three things the denominator section above requires: the reachable population and its query, a power check on any support or email condition, and whether the usage event can see passive use. Reference PRs and issues with full URLs; a bare `#NNNN` does not link from an org project.

## Keep the board current

- A read is set `Done` the moment it is taken, in the same run that reads it; closing its issue does that. An item whose Due has passed and whose Status is not `Done` is listed by title in the daily-errors email (`.claude/commands/daily-errors.md`).
- GitHub archives closed issues and PRs by itself after a week. `/cleanup` handles only what that leaves behind: `Done` items older than 7 days that are still on the board, such as an old draft or an issue that was never closed. `gh project item-list` returns no dates, so the age is the item's `updatedAt` (setting `Done` updates it), read with GraphQL. Write this query with the Write tool to a scratchpad file, here `done-age.graphql` (the `$endCursor` lives in the file, never in the command):

  ```graphql
  query($endCursor: String) {
    organization(login: "Laer-Smart") {
      projectV2(number: 4) {
        items(first: 100, after: $endCursor) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id
            updatedAt
            status: fieldValueByName(name: "Status") {
              ... on ProjectV2ItemFieldSingleSelectValue { name }
            }
          }
        }
      }
    }
  }
  ```

  Then write this one read-only line, and nothing else, with the cutoff (the run date minus 7 days) typed in, to a second scratchpad file with the Write tool and run it with `bash <file>`: the usual "scripts go in files" form (`.claude/docs/shell-hooks.md`), since its jq filter needs `|` and `<`.

  ```bash
  cd <scratchpad> && gh api graphql --paginate -F query=@done-age.graphql --jq '.data.organization.projectV2.items.nodes[] | select(.status.name=="Done" and .updatedAt < "<YYYY-MM-DD>") | .id'
  ```

  Each id it prints goes to `gh project item-archive 4 --owner Laer-Smart --id <item-id>`.

## Agent work on the board

Every piece of work has one card, so Alexander sees what agents work on and nothing is listed twice. A failure to update the board never blocks a build or a ship: warn in the report and continue.

**Before starting work on an issue**, check that nobody else is on it. Sessions run on two machines and cannot see each other's worktrees or locks:

1. Its card: `gh project item-list 4 --owner Laer-Smart --limit 400 --format json --jq '.items[] | select(.status=="In Progress") | "\(.id)\t\(.content.repository)#\(.content.number)\t\(.title)"'`. A card in `In Progress` is taken: leave it and pick other work.
2. Open PRs: `gh pr list --repo 2anki/server --state open --limit 100 --json number,title,headRefName,closingIssuesReferences`, plus a look at the titles, since a PR can say `Refs` or be about the same files.

**The builder**, when it starts:

- **The work has a card** (the GitHub issue the PR closes, or an issue in `Laer-Smart/follow-ups`): set that card to `In Progress`. Do not add the PR to the board.
- **The work has no card**: right after `gh pr create`, add the PR itself with Status `In Progress`, Area `2anki web`, Owner `Claude`, Priority `Medium`.

A PR for a private card carries the line `Closes Laer-Smart/follow-ups#<n>` and nothing else from the card.

**The shipper** sets whichever card was used to `Done` after the post-deploy check. A closing line normally does it on merge, so read the card first. When the PR closes unmerged, a PR card goes to `Done`; an issue card goes back to `Ready for Claude`, unless another PR is on it.

**The short way**, where it is installed: `python3 ~/.claude/skills/next-card/card.py` with `list`, `take [text]`, `move <text> <status> [note]` or `new <title> <body> [Field=Option ...] [Due=YYYY-MM-DD]`. `take` also claims the card, so two machines cannot both get it. Cloud sessions do not have it; use the commands below.

To find a card's item id (no `$( )`; paste the id it prints in place of `<item-id>`), match repository and number. The board stores this repo as `2anki/2anki.net`, not `2anki/server`:

```bash
gh project item-list 4 --owner Laer-Smart --limit 400 --format json --jq '.items[] | select(.content.repository=="<owner/repo>" and .content.number==<n>) | .id'
```

If it prints more than one id, set none and warn in the report. To add a PR that has no card, use its canonical URL, `https://github.com/2anki/2anki.net/pull/<n>`; the command prints the item id:

```bash
gh project item-add 4 --owner Laer-Smart --url <pr url> --format json --jq .id
```

Then set the fields with the `item-edit` lines in the recipe below. Moving a card needs only the Status line. Hook rules: no `$` or backtick after a `gh` command except a plain read, so a loop or variable goes in a script file written with the Write tool and run with `bash <file>`.

## Recipe

A read or an owner step is an issue in the private repo `Laer-Smart/follow-ups`, added to the project. Never a draft: a draft has no number, so a PR cannot close it. Write the body to a file with the Write tool. The first command prints the issue's URL and the second the item id; paste each into the next command instead of capturing it with `$( )` (`.claude/docs/shell-hooks.md`).

```bash
gh issue create --repo Laer-Smart/follow-ups --title "<title>" --body-file <file>
gh project item-add 4 --owner Laer-Smart --url <issue url> --format json --jq .id
gh project item-edit --project-id PVT_kwDOC1YeNs4Bo_mp --id <item-id> --field-id PVTSSF_lADOC1YeNs4Bo_mpzhndKnE --single-select-option-id <status-option-id>
gh project item-edit --project-id PVT_kwDOC1YeNs4Bo_mp --id <item-id> --field-id PVTSSF_lADOC1YeNs4Bo_mpzhndKqU --single-select-option-id <area-option-id>
gh project item-edit --project-id PVT_kwDOC1YeNs4Bo_mp --id <item-id> --field-id PVTSSF_lADOC1YeNs4Bo_mpzhndKqk --single-select-option-id <owner-option-id>
gh project item-edit --project-id PVT_kwDOC1YeNs4Bo_mp --id <item-id> --field-id PVTSSF_lADOC1YeNs4Bo_mpzhnomi4 --single-select-option-id <priority-option-id>
gh project item-edit --project-id PVT_kwDOC1YeNs4Bo_mp --id <item-id> --field-id PVTF_lADOC1YeNs4Bo_mpzhndKqo --date <YYYY-MM-DD>
```

| Field | Option IDs |
| --- | --- |
| Status | `Backlog` `f698fcc2`, `Todo` `f75ad846`, `Ready for Claude` `142ddccb`, `In Progress` `47fc9ee4`, `Needs you` `738aa961`, `Done` `98236657` |
| Priority (field `PVTSSF_lADOC1YeNs4Bo_mpzhnomi4`) | `High` `6839a30f`, `Medium` `2df780e4`, `Low` `20905bff` |
| Area | `2anki web` `16001be3`, `2anki app` `75390195`, `Google Ads` `00b69850`, `Distribution` `fb0de01b`, `Other apps` `e91364de`, `TubeHabit` `fdc7f46c`, `Company` `ac903c5f` |
| Owner | `Alexander` `b8f8f72c`, `Claude` `f01b09b7`, `Other agent` `ccb60974` |

If an ID stops matching, re-read them with `gh project field-list 4 --owner Laer-Smart --format json`.

Every `gh project item-list` read needs `--limit 400`: the default page is 30 items and silently drops the rest.

To find what is due: `gh project item-list 4 --owner Laer-Smart --limit 400 --format json --jq '.items[] | select(.status=="Todo" and .due != null) | "\(.due)\t\(.title)"' | sort`.

The token needs the `project` scope (`gh auth refresh -s project` if a write is refused).
