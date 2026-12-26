# SEO Agent Kit

Helps an editor decide which page to change, why, and whether the change helped. One web app, one Rust worker, one PostgreSQL database.

## Run it on this machine

You need Node 22.18 or later, pnpm 10 and Rust 1.99. Docker is not needed.

```bash
pnpm install --frozen-lockfile
```

```bash
pnpm local:up && pnpm db:migrate && pnpm dev
```

Open http://localhost:3000 and create an account. No email leaves the machine. Read the verification link with:

```bash
pnpm mail
```

Google and the AI providers are synthetic in this mode, and every page says so. To import the demo, use `tests/fixtures/demo/periods.json` and `pages.csv` in a project for `https://example.org`.

## Commands

| Command                 | What it does                                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| `pnpm check`            | Format, lint, types, Rust tests, unit tests and integration tests on real PostgreSQL. Needs `pnpm local:up`. |
| `pnpm build`            | Production web build and release worker                                                                      |
| `pnpm test:e2e`         | Browser tests in Chrome. Run `pnpm build` and `cargo build` first.                                           |
| `pnpm infra:synth`      | Tests and writes the AWS templates offline. It creates nothing.                                              |
| `pnpm restore:rehearse` | Restores a disposable database copy and checks access and deletions                                          |
| `pnpm measure`          | Times a 50,000-row import and the weekly review query                                                        |
| `pnpm local:down`       | Stops PostgreSQL and keeps its data                                                                          |
| `pnpm db:reset-dev`     | Deletes and recreates only the local development database                                                    |

## Where things are

| Path                                                                           | Contents                                                          |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `apps/web`                                                                     | Pages, sign-in, access checks and operations (`src/server/ops`)   |
| `workers/processor`                                                            | Import checks, page reading, Google sync, AI provider calls       |
| `db/app`, `db/auth`, `db/bootstrap`                                            | Migrations, and the database roles                                |
| `infra/cdk`                                                                    | AWS templates for a dev environment                               |
| `docs/execution`                                                               | Status, blockers and the next action. Start here when you resume. |
| `docs/architecture`, `docs/decisions`, `docs/metrics.md`, `docs/operations.md` | Design, choices, metric definitions, deployment and recovery      |
| `search-handoff`                                                               | The original kit. Do not edit it.                                 |
