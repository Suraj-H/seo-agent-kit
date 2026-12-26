# Blockers and open points

Nothing here stops local work. Each row stops one live step.

## Needs Suraj

| Topic           | What is missing                                                                                                                                                                                    | Works today without it                                                                  | How to check it when it arrives                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Finished events | Whether and how the weekly review should separate pages of finished events. The site knows event dates, but Google's data does not.                                                                | Every page that lost clicks is listed                                                   | The first page of losses contains only pages that someone can act on                               |
| Google sign-in  | A Google Cloud OAuth client with the two read-only scopes, and consent for the chosen property. Only customers' own Google accounts need it.                                                       | Real data for indiarunning.com through our own read-only keys, see `docs/operations.md` | Connect, sync, revoke access at Google, sync again                                                 |
| AI providers    | For each mode: a review of the terms, an account key, a cost limit and an end date                                                                                                                 | All four adapters on recorded example replies                                           | One approved, capped request for each mode, then compare the charge with the provider's usage page |
| Mail            | A mail provider and sender domain. A deployed app cannot verify sign-ups without it.                                                                                                               | Mail is written to a local folder                                                       | Sign up on dev with a real address                                                                 |
| AWS             | Account, host name, certificate, alarm address, monthly budget (about USD 110 to 115 for dev) and end date. The Google OAuth client must exist first, because the app refuses to start without it. | Templates are built and tested offline                                                  | The dev steps in `docs/operations.md`                                                              |
| Git hosting     | A Bitbucket workspace and repository on the Premium plan. Without Premium, any branch can take the image role. The repository has no remote and nothing was pushed.                                | Local commits on `build/local`                                                          | Run the pipeline once. The OIDC subject format is taken from documents and is not proven.          |
| Billing         | A vendor. Not needed until there is a paying customer.                                                                                                                                             | A signed test adapter                                                                   | Sandbox events                                                                                     |
| Pilot           | An authorised comparison and an editor's results. Without it nobody has shown that the product helps.                                                                                              | The synthetic demo                                                                      | The scorecard in `search-handoff/pilot/PILOT.md`                                                   |

## Before any provider goes live

- OpenAI and Claude require citations to be shown inline and clickable. The answer view shows a source list. Check this against the terms first.
- Set `may_export` only if the terms allow it. Without it the export leaves out the answer, its quotes and its sources.
- The brand rules (`brand-rules-3`) are English only and were never compared with human labels.

## Known limits

| Limit                                                                        | Reason                                                                                                                                    |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Docker images were never built                                               | Docker was not running and the Mac was short of memory. The pipeline step follows Atlassian's documents for ARM builds but has never run. |
| Google history is two 28-day windows per sync, not 16 months                 | No need shown yet                                                                                                                         |
| AI runs are started by hand, with no schedule                                | A schedule spends money, so it needs a cost decision                                                                                      |
| No page crawler (ticket 05b)                                                 | The brief allows it only after demand is shown. Pages are supplied by the user.                                                           |
| The screens use one site per project                                         | The tables allow more                                                                                                                     |
| Uploads stay in PostgreSQL, not S3                                           | See `docs/decisions/0001-local-build.md`                                                                                                  |
| A project export holds everything in memory, up to 100,000 rows of each kind | Fine for a pilot. Stream it before large sites use it.                                                                                    |
| No recovery targets and no named person for alarms                           | Suraj has to choose them before a release                                                                                                 |
| TypeScript 6, not 7                                                          | Not tested with 7                                                                                                                         |
