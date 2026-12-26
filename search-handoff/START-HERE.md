# Start here

**You need this kit, a working directory and one prompt.** Use a new directory for the extracted kit. Do not unpack it on top of a project. The kit has no application dependencies, accounts or secrets.

1. Give the agent the kit and access to the target workspace. Use a new empty project directory if starting fresh. For an existing project, keep these instructions beside it and retain its existing rules. Share only material you are allowed to share.
2. Pick one prompt from section 1 of [BUILD-BRIEF.md](BUILD-BRIEF.md). The default is PILOT. The BUILD LOCAL prompt is explicit permission for local development through every unblocked stage. It leaves external approvals separate. Tell the agent the actual project path.
3. For a clean session, open the extracted directory or point the agent to this file. If only one attachment is possible, use BUILD-BRIEF.md. The brief includes an independent acceptance example. A shared chat alone may not transfer files or tool access.
4. Run the offline kit checks with Python 3.10 or newer from this folder. No installation, credentials or provider calls are required.

```sh
python3 -B check.py
python3 -B pilot/review.py pilot/demo my-first-review.html
```

Open the new HTML locally or use [the included preview](pilot/demo/preview.html). The tool refuses to overwrite any output file. Choose a fresh filename for each run. Do not commit customer reports.

## What to open

| Need | File |
|---|---|
| One document for any coding agent | [Build brief](BUILD-BRIEF.md) |
| Compare the idea against existing products | [Pilot guide](pilot/PILOT.md) and [scorecard](templates/scorecard.csv) |
| Record the decision | [Review form](templates/page-review.md) and [decision](templates/decision.md) |
| First local product tasks and dependencies | [Execution tickets](docs/TICKETS.md) |
| Data ownership, jobs, UI and permissions | [Engineering contracts](docs/CONTRACTS.md) |
| AWS, testing, provider controls and release | [Verification and operations](docs/VERIFY.md) |
| Credentials by component, names only | [Environment example](templates/environment.example) |
| Access register | [Provider register](templates/provider-rights.csv) |
| Switch agent or resume later | [Progress](execution/progress.md) and [blockers](execution/blockers.md) |
| Reasons for the changes | [Original review](reference/Search-Product-Review.md) and [optional historical benchmark](reference/benchmark.py) |

AGENTS.md and CLAUDE.md point to the same plan. If the kit is nested, explicitly tell the agent to open BUILD-BRIEF.md. Never copy over repository rules. Keep one working progress record. Only one agent should edit the same file at a time. Before switching agents, save local changes and provide the same checkout or a reviewed patch plus the progress record. A chat transcript alone cannot reproduce uncommitted changes.

**[Status at packaging](execution/kit-verification.md).** The pilot tool, demonstration and kit checks are included. There is no completed SaaS, production infrastructure, live customer result or provider approval in this bundle. The historical benchmark belongs to the earlier review and is optional.
