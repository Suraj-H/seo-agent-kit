# Test, deploy and recover

This is the acceptance plan for the application. Only the offline kit is supplied. Each release record needs an environment, commit, configuration, test input class, exact commands, observed results and unresolved items. Do not mark a test passed because a plan exists.

## Local build contract

For a new project implement these root scripts. For existing projects map the commands in the README. They are acceptance targets. Do not assume the commands already exist.

| Command from the application root | Required result |
|---|---|
| `pnpm install --frozen-lockfile` and `cargo fetch --locked` | Recreate dependencies using the committed lockfiles after initial setup. Record runtime and compiler versions. |
| `pnpm local:up` and `pnpm db:migrate` | Isolated local PostgreSQL and test mail service ready. Migrations create restricted roles and schemas. Repeating leaves no pending migrations. |
| `pnpm dev` | Start web and worker with fixtures. Show local URLs for sign-in and test mail. Stop child processes cleanly. |
| `pnpm check` | Formatting, lint, strict types, unit and integration checks. Include Rust formatting, Clippy and locked workspace tests. Fail on skipped mandatory DB checks. |
| `pnpm test:e2e` | Exercise the workflow below on an isolated database. Retain only sanitised failure output. |
| `pnpm build` and `pnpm infra:synth` | Build web and Rust release, synthesize dev without credentials using explicit offline context. Assert security properties on generated templates. |
| `pnpm local:down` | Stop local services without deleting volumes. Restore testing must target a separate disposable DB. |

Use a private generated local configuration. Do not source an unfamiliar environment file. Production secrets must never be available to local tests, client bundles, Docker build arguments or pull requests. Separate fixture and live transports. Fail closed if the enabled environment is missing credentials, allowed modes, origin or budget. Keep local mail, fixtures and test authentication bypasses out of live environments. Never add a permanent demo password.

## One browser path to prove

1. Register, verify, sign in, create an organisation, project and site. Import the demo as synthetic. The product must read persisted records. Restart and reload.
2. Confirm two declines and two unmatched pages. Inspect guide, loss 30, CTR down three percentage points, AI clicks up five. Find the exact input rows. Review the supplied snapshot. Hold the edit with an explanation.
3. In another synthetic case, approve a supported edit, log a simulated external publication and save a follow-up with limited evidence. Export an authorised report. Confirm the original versions still explain it.
4. Switch to a second organisation with the same browser. Check back navigation, cached data, downloads, direct URLs and mutations. Revoke access in another session and retry. Check mobile and keyboard behaviour.
5. Disconnect a source with queued work. Delete a disposable project. Verify cancellation, retention policy, files, derived facts, reports, access logs and tombstones. Prevent restored backups from reviving deleted access.

## Negative cases that must run

| Area | Check to implement | Pass condition |
|---|---|---|
| Identity | Expired verification, reset replay, invalid origin, revoked cookie, simultaneous last-owner removals | Access refused. One owner remains. No account details in public error text. |
| PostgreSQL | Test as actual web and worker runtime roles with two organisations and two projects in one organisation. Reuse a pool of size one. Exercise INSERT, SELECT, UPDATE, DELETE, conflict paths and failed transactions. | Wrong context never returns or changes protected records. Bootstrap works. Cross-project links fail even with valid IDs. Inspect roles, grants, policy definitions and security-definer search paths. |
| Imports | Empty, duplicate, malformed, partial, stale and corrected batches. Concurrent identical upload. | Last good revision survives. Re-run creates no duplicate facts. Partial coverage visible. No stale promotion. |
| Google | Replay callback with wrong session or site. Lose property access. Simulate quota, token expiry, missing subset and pagination. | No credential mix-up. Disconnect disables jobs. Recovery keeps prior data and explains gaps. |
| Worker | Crash before and after provider acceptance. Reclaim lease. Concurrent last unit of budget. | One valid writer. Stale worker rejected. Uncertain spend blocked for reconciliation. No duplicate reservation. |
| AI | Same brand repeated, namesake, failed tools inside success, fake citation, missing provider, changed model and fabricated numeric claim with a valid source ID | Correct denominators, visible exclusions, no false trend. No unsupported explanation, hidden provider switch or paid retry. |
| Files | Active HTML, formula-like export cells, oversized upload, mislabelled URL, private destination in a controlled fetch test | No execution or unapproved network traffic. Bound size and parsing. Use safe spreadsheet export or JSON. Restrict downloads to current permissions. |

## Approvals and provider checks

Use the provider register as a record of decisions. It grants no rights by itself. Keep an explicit allow list by account, mode, purpose and field. Recheck expiry on execution and export. Require customer permission for any applicable data use. Save only approved material, with a deletion route. Keep terms, access, data consent and a cost limit separate. Recheck primary documentation when implementing. Use the links in BUILD-BRIEF and the original review.

- Google. Verify the consent screen and exact read-only scopes. Check matching GSC requests against the same property, page filters, dates, scope and aggregation. Record requests by digest. Explain missing rows and report limits. Reconcile GA4 to a separate report with the same session source, medium, landing page, event definitions and zone. Test refresh, reconnect and revoke.
- AI. Prepare human-labelled examples per adapter first. Record which modes were excluded. Before enabling one mode, check current terms and display requirements, pin a known supported model, estimate maximum call cost and reserve funds. Keep independent limits per project and globally. Run one approved low-cost test, verify tool execution, citations and usage, then reconcile. No silent fallback to a different mode.
- Optional crawler. Use supplied pages first. Before enabling fetching, prove ownership, isolate network and credentials, restrict schemes and ports, bind approved DNS resolution to connection, preserve TLS verification, enforce redirect and private-address checks on every hop and respect robots policy. Bound requests, time, decompression and bytes. Test in isolation.
- Billing later. Choose the gateway only after owner approval. Verify sandbox signatures on the raw payload, event deduplication, account binding, out-of-order delivery, cancellation and authoritative reconciliation. Never grant access from a browser success redirect.

## AWS dev sequence

1. Keep dev and production identities, data, keys and deployment roles separate. Size the Mumbai stack. Show costs for active and idle Fargate, ALB, RDS and backups, NAT or endpoints, data transfer, IPv4, logs, secrets, storage, DNS and any edge services. Add provider costs separately. Record pricing date, units and assumptions. Obtain the intended account, cost approval, expiry and cleanup plan before provisioning.
2. In CDK TypeScript define a VPC with public ingress, private application subnets and isolated DB subnets. Allow HTTPS to the web load balancer, web target traffic only from that balancer, restricted PostgreSQL from approved task groups only. Worker has no ingress. Use controlled egress for APIs and services. Require TLS, encrypted private storage, scoped task roles, separate execution roles, bounded log retention, deletion safeguards and recovery settings. Start with a regional endpoint. If adding CloudFront, prevent origin bypass and disable caching of private responses.
3. Use Bitbucket OIDC with restricted audience and repository/environment subject. Separate build and deploy permissions. No deployment credentials for untrusted branches. Build immutable images once, scan and record digests. Check CDK diff, replacements, grants, network reachability and secret handling before an approved dev deployment.
4. Take a recoverable backup first when data exists. Apply compatible migrations once under a dedicated task role with a lock. Start new tasks gradually. Check web readiness, job lease, login, two-tenant boundary, fixture import, report and alarm delivery. Inspect task health, errors, job age, quota failures, pool saturation, backup status and cost anomalies. Define alert thresholds and responders before traffic.
5. On failure pause new work, stop the rollout, return to previous compatible image digests and validate the previous workflow. Preserve uncertain charges. Do not run a destructive down migration. Restore a backup to an isolated replacement, test row counts, permissions, deletion records and application reads with outbound calls disabled. Measure actual recovery time and maximum data loss. Require a reviewed cutover plan before switching. Delay destructive schema cleanup until rollback compatibility is no longer needed.
6. Before production require a separate release decision, named operators, agreed service and recovery targets, reviewed costs, live source evidence for advertised features, unresolved-risk list and a successful dev rehearsal. Leave unsupported features off. Record the deployed commit and digests separately from local test evidence.

## Performance evidence

Track editor minutes and decision quality separately from HTTP latency. Save baseline workload, dataset size, tenant distribution, concurrency, cold and warm samples, errors, p50/p95, query time, job age and cost. Compare the same outputs and access checks under both versions. Optimise the measured slow step. A smaller workload is a scope change. Never claim a 100× improvement without comparable measurements.
