# Deploy, check and recover

Nothing here has been run against AWS. Each step needs Suraj's approval first.

## Estimated monthly cost for dev in Mumbai

Prices are from the AWS public price files on 26 December 2026, for 730 hours. Tax, data transfer and AI providers are not included.

| Item                                        | Unit price (USD)                                       | Month (USD)          |
| ------------------------------------------- | ------------------------------------------------------ | -------------------- |
| NAT gateway, one                            | 0.056 per hour, plus 0.056 per GB                      | 40.88                |
| Load balancer                               | 0.0239 per hour, plus up to one capacity unit at 0.008 | 17.45 to 23.29       |
| Public IPv4, three addresses                | 0.005 per hour each                                    | 10.95                |
| Web task, ARM, 0.5 vCPU and 1 GB            | 0.02383 per vCPU hour, 0.00261 per GB hour             | 10.60                |
| Worker task, ARM, 0.25 vCPU and 0.5 GB      | same                                                   | 5.30                 |
| PostgreSQL db.t4g.micro, single zone, 20 GB | 0.021 per hour, 0.131 per GB month                     | 17.95                |
| Secrets, encryption key, logs, alarms       | not read from a price file                             | about 6              |
| **Total**                                   |                                                        | **about 110 to 115** |

The NAT gateway is the largest item. It costs the same when nobody uses dev. Not in the table: the Bitbucket plan and its build minutes, stored images at about USD 0.10 per GB, and backups larger than the database.

## Real Google data on one Mac

`pnpm local:up`, then `pnpm dev:google`. This runs the normal app in its own database, `sak_google`. A local link stands where the fixtures stand and forwards four read-only Google requests with the service account keys in `~/.config/gsc/sa.json` and `~/.config/ga4/sa.json`. The app sees only properties those accounts can read. The keys and Google's tokens stay in the link's process, and AI providers are off. To delete the imported data, drop the database `sak_google`.

`pnpm google:check ORIGIN SEARCH_CONSOLE_PROPERTY GA4_PROPERTY` imports into a database that it deletes afterwards, asks Google the same questions directly, and fails when a Search Console number differs.

The end dates of indiarunning.com's races come from its public event data: `pnpm tsx scripts/indiarunning-dates.ts` writes `.local/indiarunning-dates.csv`, which you upload under Sources. Repeat it when new races appear, because a page without a date stays in the main list as unknown.

This does not test Google's own consent screen or a customer's refresh token. Those need the OAuth client.

## First dev deployment

Preconditions: Suraj's approval, the Bitbucket **Premium** plan (only it can limit an environment to a branch and to admins; ARM builds need Standard or Premium), a Google OAuth client, and a certificate in ap-south-1. Every command below runs in `infra/cdk`. `-c ...` stands for every value listed in `app.ts`.

1. Agree the account, cost, host name, alarm address and end date.
2. Once per account: `pnpm exec cdk bootstrap aws://ACCOUNT/ap-south-1`. It creates the roles and the bucket that CDK deploys with.
3. In Bitbucket, create the environment `dev-images`. Limit it to the `main` branch and to admins, then push a test branch that names it and check that the step is refused. Without that limit, anyone who can push a branch can push images. Then `pnpm exec cdk deploy SakDeployIdentity -c ...`.
4. Run the `build-dev-images` pipeline. Record the commit, the three digests and the scan findings that it prints. Do not go on with a critical finding.
5. `pnpm exec cdk diff SakDev -c ...`. Read replacements, permissions and network rules. Then `pnpm exec cdk deploy SakDev -c firstDeploy=true -c ...`. This starts no service, because the secrets and tables do not exist yet. The `WebDown` and `WorkerStopped` alarms are expected until step 8.
6. Confirm the alarm subscription in the email from AWS. Fill `WebKeys` and `WorkerKeys` in Secrets Manager. Use `openssl rand -base64 32` for each key. `TOKEN_KEY` must be the same in both.
7. Run the command in the `MigrateCommand` output. It returns before the task ends, so wait with `aws ecs wait tasks-stopped`, then check that `aws ecs describe-tasks` shows exit code 0 and that the log ends with "is up to date".
8. Point the host name at `BalancerAddress` in DNS. Deploy again without `firstDeploy`.
9. Check `/api/health`, sign-up, two separate organisations and the demo import. Stop the web service once and check that an alarm email arrives.

Sign-up needs a mail provider, and none is chosen. Until then, a deployed app cannot send verification links. See the blockers.

## Later releases

New code must not start before its tables exist, and the health check cannot see that.

1. Deploy with the new `migrateDigest` and the old web and worker digests. Run the migration as in step 7 above.
2. Deploy with the new web and worker digests.

## Roll back

A failed service deployment rolls back by itself. To go back by hand, deploy the previous web and worker digests. Never run a reverse migration.

Before each release, check whether the previous release can run on the new tables, and write the answer here. A migration that replaces a function or drops a column can break it.

| Migration | Can the release before it run on it?                                                                                                   |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `0009`    | Yes, except AI wording for suggestions, which would record a wrong cost. No provider is approved, so this cannot happen today.         |
| `0010`    | No. Reports, billing events and run metrics changed. Fix forward, or restore. This is safe only because nothing has been deployed yet. |

## Operator commands

The database has no public address, so these run in the migration task. Take `MigrateCommand` and add an override with the wanted arguments:

```
--overrides '{"containerOverrides":[{"name":"migrate","command":["node_modules/.bin/tsx","scripts/operator.ts","deletions"]}]}'
```

| Arguments                         | What it does                                                               |
| --------------------------------- | -------------------------------------------------------------------------- |
| `deletions`                       | Prints the deleted projects, accounts and organisations as JSON in the log |
| `reapply-deletions` `<that JSON>` | Deletes them again in a restored database                                  |
| `settle` `<key>` `<micros>`       | Closes an unclear charge, in millionths of a dollar. 0 means not charged.  |

## Restore

1. Run `deletions` on the current database and save the result outside AWS. Do this every week as well. If the live database is lost, the last saved list is the only one, and anything deleted after it comes back.
2. Restore the snapshot to a new, isolated instance in the same subnets and security group. Keep the worker stopped, so no request leaves.
3. Run the migration task and `reapply-deletions` against the copy: add `"environment":[{"name":"DB_HOST","value":"THE NEW ADDRESS"}]` to the container override. Without it, the task talks to the live database. The last log line names the server; check it.
4. Compare row counts, then test sign-in and two organisations before you switch.

`pnpm restore:rehearse` proves these steps on a small local copy. RDS recovery time is unknown until it is rehearsed.

## Reconcile an unclear charge

Find observations with the state "Charge unclear". Look up the time and provider in the provider's own usage page. Then run `settle` with the observation's id and the real cost.

## What the alarms do not cover

A job that waits too long, quota refusals from Google and the cost of one tenant have no alarm. Look at "Background work" in each project once a week until they do.
