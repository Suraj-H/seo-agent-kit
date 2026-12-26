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

The NAT gateway is the largest item. It costs the same when nobody uses dev.

## First dev deployment

1. Agree the account, cost, host name, certificate and end date.
2. In Bitbucket, create two deployment environments, `dev-images` and `dev`. Limit both to the `main` branch and to admins. Without this limit, anyone who can push a branch can take the roles. Then deploy `SakDeployIdentity` with the real workspace, repository and environment ids.
3. Build the images with the `build-dev-images` pipeline. Note the three digests.
4. Run `cdk diff` with every `-c` value from `infra/cdk/app.ts`. Read replacements, permissions and network rules. Then deploy `SakDev`.
5. Fill `WebKeys` and `WorkerKeys` in Secrets Manager. Use `openssl rand -base64 32` for each key. `TOKEN_KEY` must be the same in both.
6. Run the command in the `MigrateCommand` output once. Then start the web and worker services again.
7. Check `/api/health`, sign-up, two separate organisations, the demo import and one alarm email.

Sign-up needs a mail provider, and none is chosen. Until then, a deployed app cannot send verification links. See the blockers.

## Roll back

Deploy the previous three digests. Migrations only add, so the earlier release keeps working. Do not run a reverse migration. A failed service deployment rolls back by itself.

## Restore

1. In the current database, save the list: `select project_id from app.deletion_tombstones`.
2. Restore the snapshot to a new, isolated instance. Keep the worker stopped, so no request leaves.
3. As `app_owner`, run `select app.reapply_deletions(array[...])` with the saved list. Otherwise deleted projects come back.
4. Run the migration task. It must report nothing pending.
5. Compare row counts, then test sign-in and two organisations before you switch.

`pnpm restore:rehearse` proves steps 1 to 4 on a small local copy. RDS recovery time is unknown until it is rehearsed.

## Reconcile an unclear charge

Find observations with the state "Charge unclear". Look up the time and provider in the provider's own usage page. Then, as `app_owner`, set the row in `app.usage_reservations` to `settled` with the real cost, or `released` if there was no charge.
