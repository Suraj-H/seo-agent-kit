# Delivery tickets for BUILD LOCAL

Read BUILD-BRIEF.md first. Task numbers map to section 5. The owner selects BUILD LOCAL to start implementation. The pilot decision is still required to claim product value. Complete each independent local task, including its negative cases. Never silently delete a working feature to match a proposed directory layout.

| Task | Needs | Change and expected artefact | Focused acceptance check |
|---|---|---|---|
| 00a | Target | Inventory paths, Git state, runtime versions, commands, migration history, external actions and existing user work in docs/execution. | Repeat one existing check or explicitly record an empty target. |
| 00b | Kit or equivalent | Run synthetic triage. Create an authorised comparison record when possible. | Verify two declines, two missing comparisons, one non-decline. No fictional customer outcome. |
| 01a | 00a | Root pnpm and Cargo workspaces, .gitignore, local env validation, Compose PostgreSQL on loopback, local mail sink, README. | Fresh install and restart. No production secrets or default public DB. |
| 01b | 01a | db/auth migrations generated with pinned Better Auth tooling. apps/web login, verification, reset, logout and session helpers. | Test expired, unverified, invalid and revoked users. Check protected server actions directly. |
| 02a | 01b | db/app migrations for organisation, membership, invitations and projects. Separate schema owners. | Empty DB migration, first owner atomicity, last-owner race, duplicate invite, runtime permissions. |
| 02b | 02a | apps/web server-only tenant transaction helper, permission matrix and organisation switcher. | Two tenants, shared user, viewer denied writes, pooled rollback, stale memberships and wrong project. |
| 03a | 02b | Add immutable imports, daily or window page facts, coverage and comparison calculation. Start with the offline contract. | Exact fixture parity. Duplicate rows rejected, duplicate upload idempotent, correction replaces visible revision. |
| 03b | 03a | apps/web review list, comparison drawer, source inspector, review forms and decision history. | Browser path from registration to top decline. No hidden demo data. Refresh preserves review. |
| 03c | 03b | Publication log, comparison selection and outcome capture. | Follow-up can state insufficient evidence. No misleading claim of causal impact. No CMS write. |
| 04a | 03a | workers/processor, lease operations, usage events, local provider fixtures and status UI. Extract one canonical production calculation path. | Duplicate delivery, late write, crash recovery, cost reservation concurrency, cancellation and invalid assignment. |
| 04b | 04a | Customer OAuth, property discovery, binding and revocation. | State replay, wrong account, lost access and missing refresh credentials. Use mock transport locally. |
| 04c | 04b | Google sync, correction window, filters, GA4 context, quota backoff and manual retry. | Compare output to captured authorised totals when available. Unknown dimension combinations must fail visibly. |
| 05a | 03b | Supplied snapshot extraction, metadata audits, questions, supporting passages and unknown states. | Cover rendered-only content and source revisions. Show URL, rule version and evidence. |
| 05b | 05a + demonstrated demand | Isolated network fetcher with verified ownership and explicit budgets. | Until permitted, implement the policy and controlled tests only. Deny disallowed destinations and bound redirects. |
| 06a | 04a | Versioned experiments, brands, budget preview and per-mode permissions. | Unknown modes fail closed before dispatch. No paid calls during normal CI. |
| 06b | 06a | Separate adapter contracts and offline fixtures for OpenAI, Claude, Gemini and Perplexity. | For each parse success, no result, partial result, rate limit, malformed payload and unavailable citation. Record feature flags honestly. |
| 06c | 06b | Mention/citation metrics, inspector and coverage-aware trends. | Duplicate domain, namesake, branded prompt, provider outage and model revision. |
| 07a | 03c | Evidence-backed rules combining available sources. Add inputs from 04c, 05a and 06c when available. | Partial sources degrade explicitly. No unsupported numeric claims. |
| 07b | 07a | Optional Claude explanation, comparison with template and saved reports. | Invalid references, contradictory claims and untrusted text rejected. Fallback works without a key. |
| 08a | 02b + 04a | Usage ledger, quota reservations, export, account deletion and retention jobs. | Parallel last-slot reservation and project deletion during queued work. |
| 08b | 08a | Entitlement and billing adapter with local test events. | Verify duplicate, delayed, missing and reordered events. Sandbox and live approval stay separate. |
| 09a | 01a | Add CI early. Extend tests, non-root Docker images and CDK assertions as features land. | No PR deploy, no secrets in bundles. Test repeat build with lockfiles. |
| 09b | Local workflow | CDK dev deployment code, Bitbucket OIDC permissions, spend estimate and restore/rollback runbooks. | Offline synth and template assertions. No provision until authorised. |
| 09c | External permissions | Approved dev migration, rehearsal, smoke tests, alarms and rollback. | Document deployed image, RDS restore result, remaining risks and release recommendation. |

## Shipping rhythm

- Work on one usable path at a time. Record acceptance checks in the execution log. Use the smallest useful change. Run relevant tests during work and a complete build at a release boundary.
- If a live dependency is missing, implement the permitted boundary, use clearly labelled fixtures and track the live check separately. Avoid generating a fake integration screen with a success state.
- If a conditional feature has no demonstrated need, mark it deferred with the activation condition. Do not invent approval to complete a ticket.
- For a blank repository create actual project scripts for setup, migrations, development, local worker, checks, browser tests, CDK synthesis and clean test-data reset. Document commands that were run and their exact prerequisites. Never reset a user database.
