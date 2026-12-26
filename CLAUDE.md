# Working in this repository

1. Read `docs/execution/progress.md` and `docs/execution/blockers.md`, then `git status` and `git log -5`.
2. Run `pnpm local:up && pnpm check` before you change anything, and record failures that already exist.
3. Product rules are in `search-handoff/BUILD-BRIEF.md` and `search-handoff/docs/CONTRACTS.md`. Do not edit `search-handoff/`.

Rules that are easy to break:

- Every new tenant table needs `call protect(...)` in its migration, and `call worker_access(...)` only if the worker needs it. A test fails otherwise.
- Never edit an applied migration. Add a new file.
- The worker sees tenant rows only inside `job.begin()`. Write results in the same transaction as `job.succeed()`.
- Click loss is calculated only in `app.compare_pages`. Do not repeat it in TypeScript or Rust.
- A missing row is unknown, never zero. Google AI clicks are part of overall clicks and are never added to them.
- After `mark_dispatched`, an unclear provider result must end as `Uncertain`. Never retry it.
- Do not deploy, push, make paid calls or use live Google data without the owner's explicit approval.

After each milestone, update `docs/execution/progress.md` with the commands you ran and their real results.
