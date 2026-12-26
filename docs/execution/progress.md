# Progress

Last updated 26 December 2026. Mode: BUILD LOCAL, chosen by Suraj. Branch `build/local`. No remote. Nothing is pushed or deployed, and no paid request was made.

## Now

Every ticket that needs no outside permission is built and tested on one Mac with synthetic data, except the parts listed in decision 0001 as not built. Search Console and GA4 were also read live for www.indiarunning.com, see below. Google's consent screen, AI providers, mail and AWS are not verified.

**Next action:** Suraj reviews the current pages in the weekly review. New races need a new end dates file, see `docs/operations.md`. Decide later whether a customer needs that automated.

## Finished pages, 26 December 2026

Suraj asked for finished races in a separate group. A customer uploads end dates for any kind of page (`page,ends_on`), so nothing is specific to races. `app.review_pages` decides what is finished: the end date is before the last day of the current window. Pages without a date stay in the main list and say so. Finished pages get no suggestions and come last in reports. The dates are never guessed from traffic.

## First live Google import, 26 December 2026

Suraj chose indiarunning.com and our own read-only access. Properties, checked by host name: Search Console `sc-domain:indiarunning.com`, GA4 `indiarunning - 2022 (revamp)` (`properties/324097440`), site `https://www.indiarunning.com`. The other three Indiarunning GA4 properties measure QA hosts, one sub-site, or nothing in the last 28 days.

`pnpm google:check` passed. All eight property totals (clicks and impressions, overall and Google AI, both windows) and the six top pages equal Google's direct answers. Search Console synced in 12 s and GA4 in 4 s. The weekly review took 17 ms.

- GA4 rows without a landing page, about 3 percent of sessions, are left out. The import note now gives the number of sessions. The rows add up to more than Google's own total, because one session can appear under two landing pages.
- Most of the largest losses were pages of finished events. They now have their own list.
- The numbers themselves are not in this repository.

## Tickets

"Tested" means automated tests on local PostgreSQL 18. "Fixture" means the outside service was a local stand-in. Neither is proof of a live service.

| Ticket                                   | State                             | Evidence                                                                                                                | Not proven                                                  |
| ---------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 00a Inventory                            | Done                              | The target was an empty repository, so there was no migration history and no failing case. No external action was taken |                                                             |
| 00b Pilot                                | Kit check passed 16 of 16         | `python3 -B check.py` in `search-handoff`                                                                               | The pilot itself, blocked on authorised data                |
| 01a Workspace                            | Tested                            | Clean copy run below                                                                                                    | Docker Compose is replaced, see decision 0001               |
| 01b Sign-in                              | Tested                            | `tests/e2e`: expired, forged and foreign sessions, changed links, reset, sign-out                                       | Real mail                                                   |
| 02a, 02b Tenants                         | Tested                            | `isolation.test.ts`                                                                                                     | Cancelling an invitation has no test                        |
| 03a, 03b, 03c Imports, reviews, outcomes | Tested                            | `product.test.ts`, `tests/e2e`                                                                                          | Real exports                                                |
| 04a Worker                               | Tested                            | `jobs.test.ts`, `deployment.test.ts`                                                                                    | A job longer than its 60 second lease has no test           |
| 04b, 04c Google                          | Fixture, live reads verified      | `product.test.ts`, `pnpm google:check`                                                                                  | Google's consent screen and quota refusals                  |
| 05a Page content                         | Tested                            | `product.test.ts`, Rust tests                                                                                           |                                                             |
| 05b Page crawler                         | Deferred                          | The brief needs shown demand first. Its policy and tests are not written either                                         | Suraj to accept, see decision 0001                          |
| 06a, 06b, 06c AI visibility              | Fixture                           | `product.test.ts`, Rust tests                                                                                           | Every live provider mode. Brand rules against human labels. |
| 07a, 07b Suggestions, reports            | Tested, model choice is fixture   | `product.test.ts`                                                                                                       | A live model                                                |
| 08a Usage, export, deletion              | Tested                            | `jobs.test.ts`, `isolation.test.ts`, `product.test.ts`                                                                  | Deleting a project with millions of rows was not timed      |
| 08b Billing                              | Local test events only            | `jobs.test.ts`, `billing.test.ts`                                                                                       | Any vendor                                                  |
| 09a CI and images                        | Written                           | Pipeline steps match the local commands                                                                                 | Images never built, pipeline never run                      |
| 09b AWS templates                        | Offline synth and assertions pass | `pnpm infra:synth`                                                                                                      | Any deployment                                              |
| 09c Dev release                          | Blocked                           | Needs approval, account and budget                                                                                      |                                                             |

## Last full check

26 December 2026, 14:09 to 14:15 IST, in the main checkout on macOS with Node 22.19 and Rust 1.99, after the fixes of the phase review. The local database was upgraded from `0008` to `0010` with its data in place.

| Command                 | Result                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------- |
| `pnpm check`            | Passed in 37 s: 28 Rust, 7 unit and 69 integration tests                                       |
| `pnpm build`            | Passed                                                                                         |
| `pnpm test:e2e`         | 13 of 13 in Chrome, 1.1 minutes                                                                |
| `pnpm infra:synth`      | 8 of 8, templates written offline                                                              |
| `pnpm restore:rehearse` | Passed on a small synthetic database, now with a deleted organisation and account              |
| `pnpm measure`          | 50,000 rows imported in 1.7 s with the debug worker. Weekly review query p50 70 ms, p95 85 ms. |

The last run from a fresh clone was at commit `9dd7df2`, before these fixes. It passed.

Chrome on this Mac closes itself about 30 seconds after it starts, because of its own updater. Each browser test therefore starts its own Chrome.

On Suraj's Mac a hook stops servers that Claude started when its turn ends. If tests fail with `ECONNREFUSED 127.0.0.1:54329`, run `pnpm local:up` again.

## Independent reviews

**Security review, 26 December.** 15 problems: 1 high, 10 medium, 4 low, and no access between tenants. All fixed in `9dd7df2` and migration `0009`.

**Phase review, 26 December.** Six read-only reviewers, one or two phases each, compared `9dd7df2` with the tickets. They reported 57 points. Each was checked against the code. 55 are fixed with migration `0010` and the commit that adds this text. Two are left as they are and recorded: Google history before the last 56 days, and the project export that is held in memory.

| Phases | Most important problem found                                                                                                  | Now                                                                            |
| ------ | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 00, 01 | An expired sign-up link could not be replaced, although the app said a new one was sent                                       | A new link is sent, and a password reset also proves the address               |
| 02, 08 | An only owner could not delete the organisation or the account. Two people starting work at once could block each other       | Both work. Deletion also stops running work and removes the address everywhere |
| 03, 07 | The result of an edit could not be recorded from any Google sync                                                              | The reviewed window is used as "before". Reports show dates and decisions      |
| 04     | A late day at Google would have looked like a loss on every page                                                              | Windows end on Google's newest final day                                       |
| 05, 06 | One deeply nested upload could stop the worker for everyone. Some brand names were missed and some refusals counted as praise | Pages are read without that limit. Unclear wording is "unknown"                |
| 09     | The first deployment could not have finished, and the image step could not have built                                         | A first-deploy switch, an ARM build step and new alarms. None of it has run    |

While testing the fixes, one more problem was found and fixed: a click on "Sign in" before the page's script had loaded put the email and password in the address.

These fixes have tests, but nobody has reviewed them independently.

## Resume

1. Read `AGENTS.md`, this file and `blockers.md`.
2. `git status` and `git log -5`.
3. `pnpm local:up && pnpm check`. All tests must pass before you change anything.
