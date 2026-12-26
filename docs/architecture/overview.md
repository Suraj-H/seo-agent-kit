# Architecture

```
Browser ── HTTPS ── Next.js web app ── role web_auth ──► schema auth (Better Auth)
                          │
                          └── role web_app ──► schema app (row security) ◄── role worker ── Rust worker ── HTTPS ── Google, AI providers
```

There is no API between the web app and the worker. The web app writes a job in the same transaction as the change that needs it. The worker claims it from PostgreSQL.

## Tenant isolation

- The web app opens a transaction and sets the verified user and the wanted organisation as local settings.
- `app.org_id()` returns the organisation only if that user has an active membership. Every policy uses it, so a guessed id gives nothing, and a removed member loses access on the next statement.
- Roles are owner, editor and viewer. `app.can()` checks them in the policies, not only in the web code.
- Every tenant table has `organization_id` in its key, and foreign keys carry it, so rows of two tenants or projects cannot be linked.
- The worker has no standing access. Its policies open only for the project of a job it holds a live lease on.

Remaining trust: the web process holds the database password for `web_app` and tells the database who the user is. Someone who controls that process can act as any user. This is the accepted cost of not running a separate API.

## Jobs

A claim raises the lease generation. Results and the final job state commit together, and that commit fails if the generation has changed. So a slow or revived worker cannot overwrite newer work. Network calls happen outside transactions.

For paid calls, the worker first commits "dispatched". If it then stops, the next worker does not send again. The observation becomes "charge unclear" and keeps its cost reservation until a person reconciles it.

## Imports

An import is a revision. The worker checks all rows, then replaces the visible revision in one transaction. A refused file or failed sync leaves the last good revision in place. The same content adds nothing.

## What is not here, and when to add it

| Left out                      | Add it when                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------- |
| Redis, SQS                    | Job wait time or lock contention in PostgreSQL is measured as a problem         |
| Separate API, internal tokens | Another client needs the API, or the web process must not hold `web_app` access |
| S3 for uploads                | Files grow beyond the 5 MB limit, or their storage becomes a measured cost      |
| Page fetching                 | Customers show they cannot supply pages, and site ownership can be proven       |
| CloudFront, WAF               | Public traffic justifies them                                                   |
