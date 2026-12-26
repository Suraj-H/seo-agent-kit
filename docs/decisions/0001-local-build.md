# 0001 Choices made during the first local build

Date: 26 December 2026. State: in use, open for review by Suraj.

| Choice                                                                                       | Why                                                                                                                           | Cost                                            |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Local PostgreSQL 18 comes from a pinned npm package, not Docker Compose as the kit suggested | Works with no Docker process on a Mac that was short of memory. PostgreSQL 14, already installed, is past its support date.   | The local binary is not the RDS build           |
| The Rust worker checks every CSV, from the first import                                      | One parser instead of a TypeScript one now and a Rust one later                                                               | An upload needs the worker to be running        |
| Click loss is a SQL function used by all readers                                             | One definition, and row security applies to it                                                                                | Logic lives in a migration                      |
| Uploaded files stay in PostgreSQL, up to 5 MB, for 90 days                                   | Same transaction, tenant rules and deletion as the rest. The approved stack lists private S3; it is not needed for this size. | Larger files will need S3                       |
| Test mode sends real HTTP requests to a local stand-in server                                | The same code runs in tests and live                                                                                          | The stand-in must follow the vendors' documents |
| Billing has a signed test adapter with no vendor                                             | Proves order, repeat and signature rules before a vendor is chosen                                                            | None live                                       |
| TypeScript 6.0.3, not 7.1                                                                    | Not tested with version 7. Next.js uses the compiler's JavaScript API.                                                        | Upgrade later                                   |
| A 10% change separates views from click rate in the suggestions                              | A starting value so the rules are testable                                                                                    | Not researched. Review it with real use.        |
| Gemini with Google Search has no adapter at all                                              | Google's terms restrict storing and analysing those results                                                                   | No Gemini citations                             |

## Where the kit and the project instructions differ

| Point          | Kit                   | Project instructions                  | What was done                                         |
| -------------- | --------------------- | ------------------------------------- | ----------------------------------------------------- |
| Local database | Docker Compose        | Not specified                         | Native PostgreSQL 18                                  |
| Storage        | Files in private S3   | Private S3                            | PostgreSQL for now, see above                         |
| Order          | Pilot before building | Pilot or local build, chosen by Suraj | Suraj chose the local build. The pilot is still open. |
