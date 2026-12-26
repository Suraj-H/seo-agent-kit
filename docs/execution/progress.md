# Progress

Last updated 26 December 2026. Mode: BUILD LOCAL, chosen by Suraj. Branch `build/local`. No remote. Nothing is pushed or deployed, and no paid request was made.

## Now

Every ticket that needs no outside permission is built and tested on one Mac with synthetic data. No live integration is verified.

**Next action:** Suraj reviews the app locally and chooses the Google property. Then connect it in a live local setup and compare one sync with Google's own screens. See `blockers.md`.

## Tickets

"Tested" means automated tests on local PostgreSQL 18. "Fixture" means the outside service was a local stand-in. Neither is proof of a live service.

| Ticket | State | Evidence | Not proven |
| --- | --- | --- | --- |
| 00a Inventory | Done | The target was an empty repository | |
| 00b Pilot | Kit check passed 16 of 16 | `python3 -B check.py` in `search-handoff` | The pilot itself, blocked on authorised data |
| 01a Workspace | Tested | Clean copy run below | Docker Compose is replaced, see decision 0001 |
| 01b Sign-in | Tested | `tests/e2e` | Real mail |
| 02a, 02b Tenants | Tested | `isolation.test.ts` | |
| 03a, 03b, 03c Imports, reviews, outcomes | Tested | `product.test.ts`, `tests/e2e` | Real exports |
| 04a Worker | Tested | `jobs.test.ts`, `deployment.test.ts` | |
| 04b, 04c Google | Fixture | `product.test.ts` | Live consent, quota and totals |
| 05a Page content | Tested | `product.test.ts`, Rust tests | |
| 05b Page crawler | Deferred | The brief needs shown demand first | |
| 06a, 06b, 06c AI visibility | Fixture | `product.test.ts`, Rust tests | Every live provider mode. Brand rules against human labels. |
| 07a, 07b Suggestions, reports | Tested, model wording is fixture | `product.test.ts` | Live model wording |
| 08a Usage, export, deletion | Tested | `jobs.test.ts`, `product.test.ts` | |
| 08b Billing | Local test events only | `jobs.test.ts` | Any vendor |
| 09a CI and images | Written | Pipeline steps match the local commands | Images never built, pipeline never run |
| 09b AWS templates | Offline synth and assertions pass | `pnpm infra:synth` | Any deployment |
| 09c Dev release | Blocked | Needs approval, account and budget | |

## Last full check

A fresh clone of commit `9dd7df2`, 26 December 2026, on macOS with Node 22.19 and Rust 1.99:

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile`, `pnpm local:up`, `pnpm db:migrate` | Passed |
| `pnpm check` | Passed in 91 s: 20 Rust, 6 unit and 55 integration tests |
| `pnpm build` | Passed in 67 s |
| `pnpm test:e2e` | 10 of 10 in Chrome |
| `pnpm infra:synth` | 6 of 6, templates written offline |
| `pnpm restore:rehearse` | Passed on a small synthetic database |
| `pnpm measure` | 50,000 rows imported in 1.8 s with the debug worker. Weekly review query p50 69 ms, p95 72 ms. |
| `pnpm dev` | Health check and sign-in page answer |

On Suraj's Mac a hook stops servers that Claude started when its turn ends. If tests fail with `ECONNREFUSED 127.0.0.1:54329`, run `pnpm local:up` again.

## Independent review

A separate read-only review on 26 December found 15 problems: 1 high, 10 medium, 4 low, and no access between tenants. All 15 are fixed in commit `9dd7df2` and migration `0009_review_fixes.sql`. The most important ones:

- Repeated model-wording requests could pass the cost limits. It was not reachable, because no provider is approved.
- An unclear or cancelled paid request could be recorded as free.
- Better Auth's own delete address skipped the last-owner check.
- A crafted sign-in link could send a person to another site after sign-in.
- A cancelled import blocked the same file for good.
- Changing the Google property during a sync could publish the old property's data.
- "I cannot recommend X" counted as a recommendation.

The fixes have tests, but a second independent review of them was not done.

## Resume

1. Read `AGENTS.md`, this file and `blockers.md`.
2. `git status` and `git log -5`.
3. `pnpm local:up && pnpm check`. All tests must pass before you change anything.
