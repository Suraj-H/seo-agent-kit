# Engineering contracts

These contracts describe behaviour. Adapt file names to an existing project and record material changes.

## UI and operations

Use a compact, keyboard-accessible interface with visible focus, explicit labels and text equivalents for charts. Test desktop and narrow mobile layouts. Show the selected organisation, project, report interval, freshness and coverage. Never rely on colour alone. Use real empty states and explicit demo mode.

| Screen | Server operation | Required behaviours |
|---|---|---|
| Account and workspace | getSession, listOrganizations, createOrganization, inviteMember, acceptInvite, changeMembership | Verify active subject. Clear tenant-scoped client state on switch. Bind invitations to verified email, hash and expire tokens. Use editor or viewer invitations. Only an existing owner can promote an active member to owner with a fresh identity check. |
| Project and site | listProjects, createProject, updateProject, archiveProject | Enforce membership on every call. Separate project registration from domain verification. Archive disables future jobs. |
| Sources | previewImport, publishImport, listImports, connectGoogle, selectProperty, sync, disconnect | Validate scope, reject mismatches, show revision and reconciliation, never expose credentials. |
| Weekly review | comparePages, inspectEvidence, createReview, decideReview, recordPublication, recordOutcome | Support hold and no-change. Separate observed counts, hypothesis, proposed action and outcome. |
| Content | attachSnapshot, inspectPage, mapQuestion, listFindings | Show passage, evidence version and unknown state. No automated edit. |
| AI observations | previewCost, scheduleExperiment, inspectObservation, compareCohorts | Separate tool execution from request success. Show missing data, supported mode and limits. |
| Reports and settings | createReport, exportProject, requestDeletion, getUsage | Recheck access at read and download time. Enforce retention and deletion across raw, derived and stored output. |

Each business operation takes validated project context when required. Derive the actor from the server session. Use typed results and stable error codes, a request ID and safe messages. Use cursor pagination and a stable secondary key. Distinguish missing session, forbidden action, missing resource, invalid input, conflict, quota and unavailable dependency. Avoid exposing other tenants' resource existence. A repeated mutation with the same idempotency key and different input must fail.

## Contracts for data

Use auth schema IDs as generated. Do not assume UUID identity subjects. Use UUID application IDs, UTC timestamps, explicit report dates, currency plus integer minor units or exact decimals for cost. Version algorithms and source data. Use one consistent name, organization_id, in all application tables. Preserve site scope when one project has multiple sites.

| Entity | Required keys and constraints |
|---|---|
| Organization, membership | Organization ID, unique (organization, authenticated subject), role, status. Bootstrap creator and owner in one constrained transaction. |
| Project, site | Unique (organization,id) for project and (organization,project,id) for site. Descendants reference the complete parent key. |
| Connection | Project, site, external property, provider, scopes, state, generation, verified time. Credentials kept outside readable business views with encryption context bound to owner and connection. |
| Import | Site, property, source, request fingerprint, window, zone, filters, grain, state, export time, coverage, revision, input digest. Unique logical request and input digest. One active revision per comparable snapshot. |
| Fact | Import key plus source dimensions. Store counts before computed ratios. Distinguish overall and generativeAi. Store GA4 separately. Retain query keys only where permitted. |
| Evidence | Project, site, source revision, source row or permitted excerpt, type, measured time, retention deadline. Use typed references or a scoped source registry with actual foreign keys. |
| Review | Project, site, page, question, version, decision, actor, timestamp, alternative explanation, evidence links and optimistic version check. Immutable decision history. |
| Publication and outcome | Review version, actual publication time, content version, preselected comparator, measure, guardrail, baseline, follow-up window, limitations and result. |
| Jobs and usage | Scoped logical operation, deduplication key, status, attempts, next eligible time, lease generation, expiry, request ID, reservation, actual usage and reconciliation status. |
| GEO | Prompt revision, neutral or branded, requested and effective context, model, search mode, observation status, eligible flags, permitted response evidence, brand aliases and extraction version. |
| Audit | Scoped actor, action, resource, time, request ID, result. No secrets, auth headers or raw payloads. |

## Transaction and worker rules

1. Authenticate in Better Auth. Open one DB transaction with a restricted app role. Set the verified actor using parameterised transaction-local settings. Select only that actor's own active membership. Check role, set authorized organization locally and assert project and site relationships. Run all queries on that same connection. Commit or roll back and release. Use a non-recursive membership policy.
2. Fail closed on missing or empty context. Never give normal roles table ownership or BYPASSRLS. Restrict owner bootstrap and membership administration to small reviewed operations. Lock membership or recheck before sensitive writes. Verify a suspended user cannot benefit from a cached result. Do not treat mutable connection settings alone as an independent identity proof against a compromised database client.
3. Job creation, quota reservation and related business mutation are atomic. Queue claim must be a narrow operation returning an authorised assignment. Do not grant the worker general access to every tenant table. Lease expiry permits another attempt. Only the current lease generation can write. Bind a job to its active project and current connection generation. Stop on disconnect or deletion.
4. No long DB transaction around network activity. Apply bounded retries with jitter and quota backoff to safe requests. Store only safe errors and IDs. A provider timeout after possible acceptance is an unknown cost. Reconcile via provider records or documented idempotency before resubmitting.
5. Write to an unexposed import revision. Promote in one transaction only after all required chunks and validation pass. Cache by access scope, organization, site, source revision, filter and metric version. Reauthorize each read. Profile realistic repeat counts before adding snapshots.

## Source-specific acceptance

- Google. Request read-only analytics and webmasters scopes. Separate login from consent. Preserve property, host, canonical, filters, time zone and report granularity. Mark absent rows unknown. Keep daily and window totals distinct. Verify provider support before scheduling. Use a staging revision on correction. Never fabricate missing history.
- AEO. Capture page title, metadata, heading tree, canonical, index directives, applicable structured data and rule version. Separate syntax from eligibility. Map approved questions to page snapshots with exact passages and reviewer status. Report the covered fraction over evaluated questions and the number of unknowns. Missing structured data alone is no general failure.
- GEO. Show run coverage and comparability. Count brand at most once per eligible answer, cited domain at most once per observable answer. Share of voice uses unique brand-answer pairs over all tracked brand-answer pairs for a fixed cohort. Zero denominators are unavailable. Use native URL parsing, compare exact hosts or permitted subdomains, distinguish aliases and namesakes, and separate links retrieved from links cited.
- Intelligence. Use a closed set of facts and actions. Render counts from records, enforce a scoped evidence whitelist, require exact quotes and reject contradictions. No tool execution from page text. If human reviewers find no advantage over deterministic templates, turn off optional generation. Keep reports reproducible as of a named cutoff.
