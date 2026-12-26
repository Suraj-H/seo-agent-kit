# Should we build this search product?

**Decision memo and replacement agent brief · 26 December 2026 · Proposed for review**

**Stop the current six-phase build order.** Test whether we can help an editor choose, ship and evaluate one better page change. Fund the SaaS only if the workflow beats an existing alternative. Keep the proposed stack as an option for delivery.

**Evidence available.** The work area contained no project checkout or customer export. No connected property, provider account or deployed application was tested. I reviewed primary sources and project documentation and ran the synthetic checks in the appendix. Direct links below identify the source of each external claim. Workflows, targets and thresholds in this memo are proposals. They are not customer or production results.

## 1. Which problem is worth solving?

| If the purpose is… | First choice | What would justify new software? |
|---|---|---|
| Reporting for one company | Link Search Console and GA4. Add OpenSEO only where useful. | A repeated task still requires manual reconciliation, with time or error data to show it. |
| Managed work for clients | Trial OpenSEO plus a change log with a consenting client. | A repeated gap in client permissions, prioritisation, evidence or follow-up, with a paying pilot. |
| A standalone SaaS | Run the same test across independent teams before building a tenant platform. | Teams repeat the workflow, prefer it to the baseline and pay enough to cover delivery. |

The original request was a dashboard. The scope grew into a commercial platform. No evidence in this session establishes who buys it, which workflow is slowest or what they will pay. A faster dashboard will not resolve those questions.

### What exists today

| Alternative | Documented overlap | What to test directly |
|---|---|---|
| [Google Analytics](https://support.google.com/analytics/answer/19061024?hl=en) | Linked Search Console data includes a Google generative AI report by page, country and device. | Can the operator make the decision from the existing reports alone? |
| [OpenSEO.so Google tools](https://www.openseo.so/docs/google-integrations) and [AI audit](https://openseo.so/docs/skills/ai-visibility-audit) | Connects GSC and GA4, compares search and landing-page data, reviews competitor citations and recommends concrete changes with supporting prompts and pages. [Hosted plans](https://www.openseo.so/pricing) start at USD 10 per month plus any extra usage. | Can it produce the same evidence, suggested edit and follow-up with less work? The base price does not guarantee equivalent coverage. |
| [OpenSEO.gg](https://github.com/duckduckdeploy/openseo) | Its repository now lists Google Analytics, GSC, audits, AI monitoring and spend controls. Its domain-linked mention rule changes the meaning of a mention. | Compare identical prompts and raw evidence. Check connector depth and isolation separately. |
| [Peec Actions](https://peec.ai/blog/introducing-actions) and [SEOTesting](https://seotesting.com/llm-traffic/) | Peec prioritises work from visibility data. SEOTesting measures referral changes around edits. These are different products and methods. | Can either complete the review with enough supporting data? A visit from an AI referrer is different from a citation. |

These are supplier descriptions. They disprove the claim that evidence-linked suggestions alone are new. They do not establish accuracy, parity, tenant security or customer preference. Start with an evaluation, without copying a codebase. For selective reuse, record the source revision, licence, notices, maintenance, dependencies, data rights and fixture results.

## 2. The first experiment

**Decision to test** – Which page should we edit this week, what exact change is justified, and when will we check it? Use a person who already makes that decision. Record their normal tool, past examples, time spent, approval process, success event and budget.

1. **Freeze the inputs.** Use one authorised site and two complete, equal weekday windows, initially 28 days each. Save the property, report scope, dates, time zone, filters and export time. Use final data. If the site is seasonal, also review a comparable seasonal period. Work locally with minimal exports. Do not upload a customer file to an outside tool without authority.
2. **Run the baseline first.** Ask the editor to select up to three changes using their usual method and the strongest available comparator. Record setup time separately from task time, evidence, errors and cost. Give both methods equivalent data access. If a connector cannot be used, mark that comparison untested.
3. **Create a short list.** Use overall Google page clicks and impressions to find absolute losses. Put AI clicks and impressions beside overall as a subset. Record new, missing and unmatched pages separately. Inspect the relevant query mix, device, position, redirects, seasonality and major changes. A click loss is a review signal. It is insufficient evidence for a rewrite.
4. **Review the page.** Start with a customer-supplied page snapshot. Choose a real question from available search data or the customer. Quote where it is answered, partly answered or absent in that snapshot. Record ambiguous and unavailable evidence. Confirm the content manually. A missing paragraph in extracted text may be a rendering problem.
5. **Compare decisions.** Present short proposals without tool labels to a reviewer. Randomise order. For repeated rounds alternate the order of methods on comparable sets of pages to reduce learning effects. Record time to a defensible decision, unsupported claims, accepted edits and what shipped. Allow a decision to leave the page unchanged.
6. **Measure after the edit.** Before publishing, save the edit date, page version, primary metric, guardrail, comparison pages and next review date. Compare like periods after the page is exposed. Where possible use a randomised staggered rollout across comparable pages. Otherwise report observational results with confounders. Measure pre-period trends and avoid choosing controls after seeing results. If exposure or data is insufficient, say so.

### Pilot scorecard

| Field | Existing workflow | Proposed workflow |
|---|---|---|
| Site, operator, round, evidence cut-off | | |
| Setup minutes / active review minutes | | |
| Eligible pages / missing or excluded pages | | |
| Proposed edits / supported / accepted / actually shipped | | |
| Unsupported claims / wrong links | | |
| Tool cost / operator time / rework | | |
| Used again without reminders? | | |
| Decision owner and next review date | | |

**Proposed commercial gate.** Recruit three independent teams for two weekly rounds. Continue to a private pilot if at least two return and ship a supported edit, median paired review time falls by at least 30% with no fall in review quality, no critical evidence error passes review, and at least one buyer commits to a paid pilot. Set the thresholds before showing results. A small pilot guides spending. It cannot establish market size or causal traffic lift. If the existing workflow ties, use it. If time improves but nobody pays, consider an internal tool. If this is for one company, use the value of time saved against operating cost instead of the paid-pilot test.

### Required output for each proposed change

- Site, page, version and question. One proposed edit or an explicit reason to leave the page alone.
- Observed facts with source rows, clicked-through URLs where permitted, dates and exclusions. Keep interpretation separate.
- Most plausible alternative explanation and any evidence that would change the decision.
- Owner, approval, publish date, follow-up date and primary metric. Include a business guardrail such as relevant GA4 key events.
- Before, after, matched comparison, missing data and result. Permit improvement, deterioration, no clear change and insufficient evidence. Never auto-publish.

## 3. Data rules that change the build

| Risk | Required implementation |
|---|---|
| Double counting | The [Search Analytics API](https://developers.google.com/webmaster-tools/v1/searchanalytics/query) includes generative AI in overall. Query overall and generativeAi separately with identical filters. Never add them. Do not infer exact distinct non-AI impressions by subtraction. |
| False attribution | [AI API scope](https://developers.google.com/search/blog/2026/12/search-console-api-ai-platforms) supports clicks, impressions and CTR since 18 May 2026. No query-level breakdown or position. [Insights query groups](https://developers.google.com/search/blog/2026/12/search-generative-ai-insights) are a limited rollout and do not provide exact prompts. Avoid claims about a specific answer or AI-attributed conversion. Google Search AI and the Gemini app are different surfaces. |
| Totals and coverage | Keep property, page, query and query-page reports separate. Save request signature, aggregation, scope, filters, source date, freshness, coverage and import revision. [Google reports](https://support.google.com/webmasters/answer/16984139?hl=en) can limit tables to 1,000 rows. [Queries can be omitted](https://developers.google.com/search/blog/2022/10/performance-data-deep-dive). Do not sum query rows to recover property totals. Missing is unknown. |
| Multiplying visits | [Clicks and sessions differ](https://developers.google.com/search/docs/monitor-debug/google-analytics-search-console). Reconcile host, canonical URL, redirect, parameters and source time zones before comparison. Keep original keys. Compare GA4 Google organic sessions with compatible GSC scope. Aggregate each side once per comparable page and window. Never assign session totals to each query. |
| Misleading conversions | Use [configured GA4 key events](https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema). Events can repeat. If reporting a session rate, count sessions with a selected event divided by eligible sessions, or use a compatible GA4 rate. Record definition changes. |
| Invalid inference | For CTR divide total clicks by total impressions at the same grain. Handle zero denominator as unavailable. Fetch reported average position for the requested window. Avoid averaging percentages or daily averages. AEO measures coverage against a named question set. [Google requires no special AI markup](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide). |
| Provider comparisons | Separate direct models, grounded API answers, Google Search reports, referrals and consumer observations. Record prompt revision, neutral vs branded wording, requested and effective locale, provider, model, tool execution, date and coverage. Mark unsupported settings. Compare matched samples only. |

### Checks that caught errors in the earlier design

- Three query rows joined to one GA4 row with 40 sessions produced **120** when summed. Aggregating before joining returned **40**. The SQL fixture runs in the companion script.
- One click in one impression and nine clicks in 99 impressions yield **10%** combined CTR. Averaging those percentages gives approximately **54.55%**.
- With 8/10 mentions from one provider and 2/10 from another, a pooled rate is **50%**. If the second provider fails entirely and the first stays at 8/10, the pooled result rises to **80%** without evidence of improvement. Display the missing provider and 10/20 coverage. Withhold the pooled trend.
- Count a brand once per eligible answer for mention rate. Count a domain once per eligible answer with reliable citation observation for citation rate. Exclude tool failures and unobservable citations. Keep valid observed zeroes. Report eligible, excluded and scheduled counts. Separate cited links from retrieved sources. Brand share can use distinct brand-answer pairs divided by all tracked brand-answer pairs in matched runs. Keep the brand set fixed and versioned.

## 4. Provider feasibility before feature development

Create a per-provider and per-mode register covering collection, storage, analysis, display, export, retention, onward transfer, region and deletion. Record the applicable agreement and review date. Unknown permission disables that operation. This is a product risk review, not legal clearance.

| Integration | Evidence and decision |
|---|---|
| Google customer data | [User Data Policy](https://developers.google.com/terms/api-services-user-data-policy) includes disclosure, consent and limited-use requirements for covered scopes, including derived data. Verify exact scopes and terms before sending any data to an AI service. Default to local analysis. [Testing mode](https://developers.google.com/identity/protocols/oauth2) can make external OAuth refresh tokens expire after seven days for these scopes. Test reconnection across that boundary. |
| Gemini with Google Search grounding | [Published terms](https://ai.google.dev/gemini-api/terms) restrict analysis, automated collection of links and storage with narrow exceptions. Disable the proposed automated archive, analytics and citation tracker for this mode unless separate applicable rights cover it. A direct Gemini answer would be a different experiment. GSC cannot substitute for Gemini app monitoring. |
| Perplexity | [Migration guidance](https://docs.perplexity.ai/docs/agent-api/migrate-from-sonar/overview) says Sonar Chat Completions support ended 27 September 2026. Use the Agent API for a new answer adapter. Record the actual underlying model. A ranked search list is not a generated answer. |
| OpenAI | [Responses web search](https://developers.openai.com/api/docs/guides/tools-web-search) returns citation annotations and has display rules. Preserve prominent clickable inline citations when displaying results. Check terms for each proposed use before enabling it. |
| Claude | [Web search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool) may make multiple searches or return a tool error inside HTTP 200. Parse tool blocks and respect attribution requirements. Keep the recommendation call separate from monitoring. |

Only pilot a mode after rights and budget checks. Use a fixed prompt set, a human-labelled validation sample, repeated runs and held-out topics. Record false matches, missed mentions and URL precision by provider. Before a wide release, show whether a provider changes an editor's decision enough to justify its extra cost. If a required mode is unavailable, disclose the gap instead of silently changing the metric.

## 5. Simpler architecture if the pilot wins

This is a proposed change to the previous agent brief. It has not been deployed. It removes two early sources of complexity, the synchronous service identity bridge and the database-to-queue handoff.

| Stage | Ship | Delay until there is a reason |
|---|---|---|
| Discovery | Local authorised exports, spreadsheet, page snapshots and change log. No accounts or infrastructure required for the test. | Cloud resources, OAuth app, paid AI campaigns, network crawling. |
| Private SaaS | One Next.js application with Better Auth, server-only business functions, short PostgreSQL transactions and an isolated Rust process for imports and scheduled analysis. One monorepo. | Separate Axum HTTP service, internal assertions, service discovery, extra network hop and duplicate API clients. |
| Growth | Split by measured load or security need. Keep a separate network-restricted fetcher if crawling starts. | Further workers, SQS, Redis, external keyword data, JS rendering and MCP until justified. |

**Trade-off.** A single web process handles identity and application data. It holds two restricted database credentials. This simplifies the request path but increases the impact of a web compromise. Keep the private Rust API if independent permission isolation, external API clients, an existing tested implementation or a team boundary warrants it. If the existing design already works, benchmark it before replacing it. Rust remains responsible for batch processing. No language performance advantage was measured.

**Minimal repository.** Keep apps/web, workers/processor, db/auth, db/app, infra/cdk, tests/fixtures and docs. Keep one SQL migration owner per schema. Use a typed server-side call for internal reads. Add an OpenAPI contract when a separate HTTP client exists. Avoid mirroring every table as a crate or API.

**Small data model.** Better Auth owns identities and sessions. Application tables start with organizations, memberships, projects, imports, page_metrics, reviews, evidence_refs, outcomes, audit_events and jobs. Attach websites and external property keys explicitly to each project. Add typed observations in the phase that needs them. Use ordinary SQL relations and immutable import identifiers. A graph database adds no demonstrated value here.

### Controls required before enabling a feature

1. **Authentication and access.** Use [Better Auth server session checks](https://better-auth.com/docs/integrations/next) at every protected server entry point. Check the [revocation behaviour](https://better-auth.com/docs/concepts/session-management) with any caching enabled. Require verified identity for invitations. Owner controls membership and integrations, editor proposes changes, viewer reads. Add an admin role only with an explicit permission matrix. Constrain mutations by origin and CSRF controls. Avoid shared caches for private pages.
2. **PostgreSQL isolation.** Use separate migration, auth, app and worker roles. Runtime roles cannot own protected tables or bypass RLS. In one transaction set verified user context, read only that user's live memberships, check role, set the approved organization context locally, then run all queries. Require both membership and organization match on business rows. Use write checks too. An atomic restricted operation must create the organization and first owner. Gate invitations and last-owner removal. A context variable alone is not proof of membership. See [RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) and [transaction settings](https://www.postgresql.org/docs/current/functions-admin.html).
3. **Correct the old schema.** Independent references to organization and project permit a mismatched pair. Use a parent unique key (organization_id, project_id) and matching composite foreign key. Carry project scope to evidence, provider credentials and jobs. A recommendation for site A must never reference site B, even within one organization when project access differs. Check [PostgreSQL constraints](https://www.postgresql.org/docs/current/ddl-constraints.html). Test without context, with a wrong organization, on a reused connection after rollback, and with a suspended membership. Run tests on actual PostgreSQL as runtime roles.
4. **Jobs.** Insert job records in the same transaction as the request. Use a narrow dispatcher that can claim work across tenants without general access to business data. Use [SKIP LOCKED](https://www.postgresql.org/docs/current/sql-select.html) only for queue claims. Commit the lease before network I/O. Validate assignment and job-to-project binding on each write. Reject late completions with a lease generation check. Test crashes after provider acceptance but before local commit. Mark uncertain paid calls for reconciliation. Do not blindly repeat them. If queue contention or isolation needs justify SQS, use a [transactional outbox](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html) and [duplicate-safe consumers](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/standard-queues-at-least-once-delivery.html).
5. **Google.** Separate customer consent from login. Bind one-use OAuth state to initiating session, project and callback. Use read-only scopes, a supported OAuth library, encrypted refresh tokens, property access checks and revocation. Reject pending jobs on disconnect. Version each import. Publish a new snapshot atomically after validation. Preserve last good data on partial sync. Label provisional results and missing data. Track data lineage through deletion and export.
6. **Crawler.** Start with supplied content. Later verify domain control. Isolate the fetcher from database access, tokens and general cloud credentials. Apply enforced egress policy, validated DNS-to-connection binding, port and scheme restrictions, redirect checks, robots policy and response budgets. Revalidate sitemap and link destinations. Preserve TLS hostname verification. Test on controlled fixtures. Treat JavaScript-only pages as unknown. See [OWASP guidance](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).
7. **AI.** Track rights and usage before first paid call. Validate provenance, numeric claims and excerpts in addition to schema and valid IDs. Treat pages and model outputs as untrusted. Give the explanation model no publishing or database tools. Render values directly from records. Provide a deterministic fallback. A valid evidence ID can still be cited in support of the wrong statement.
8. **AWS.** Retain Mumbai, CDK TypeScript, Bitbucket OIDC and dev first. Keep private ECS web and worker tasks, isolated RDS, per-role Secrets Manager and KMS permissions. If using CloudFront plus WAF, serve the web target only, [restrict the origin](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/restrict-access-to-load-balancer.html) and disable private response caching. Plan the [viewer certificate](https://docs.aws.amazon.com/cloudfront/latest/APIReference/API_ViewerCertificate.html) and [global WAF](https://docs.aws.amazon.com/waf/latest/developerguide/how-aws-waf-works-resources.html) in us-east-1. Review external provider data flows before promising residency. No public worker or database. CI checks lockfiles, builds, isolation tests, migrations, CDK synth and IAM/network assertions. Run migrations once, then roll out, verify and restore a test backup. Require budget approval before spend and explicit production approval.

## 6. Replace the six-phase sequence

| Old phase | New decision and exit test |
|---|---|
| 1 · Foundation | Start with the offline pilot. If it passes, build the smallest authenticated, isolated workflow for two tenants. Prove access, revocation, no data leakage, backup restore and repeatable dev deployment. |
| 2 · Google | Import overall and AI page data first. Add read-only API sync after repeated use. GA4 business context is optional. Reconcile like-for-like extracts, time zones, exclusions and repeat imports. |
| 3 · AEO | Review supplied content for one question. Store the supporting passage or explicit unknown. Build crawling only if manual extraction is the measured obstacle and containment tests pass. |
| 4 · GEO | First use Google's AI report. Add one permitted experiment when it changes a decision. Evaluate each additional provider separately, with matched prompts and human validation. Keep all four on the evaluation list. Do not advertise four live trackers without four valid modes. |
| 5 · Intelligence | Start with human review and change history in the pilot. Later test Claude explanations against a template on the same evidence. Require improved reviewer utility without additional unsupported claims or unacceptable cost. |
| 6 · Commercial | Test willingness to pay first. Add payment automation after repeatable demand. Require atomic quotas, signed idempotent webhooks, billing reconciliation, retention and deletion, incident practice, recovery tests and rollout approval before commercial launch. |

**Unit economics.** For each tenant measure collected price minus provider searches, model tokens, worker time, storage, network charges, support time and refunds. Include an allocation for idle infrastructure in the profitability review. Reconcile actual bills. Fargate bills [requested compute over runtime](https://aws.amazon.com/fargate/pricing/), and [NAT](https://aws.amazon.com/vpc/pricing/) has hourly and traffic costs. Do not infer a Mumbai monthly total without a sized deployment.

**Illustrative workload.** The earlier example used 100 prompts × 4 providers × 30 daily runs = 12,000 scheduled checks. A pilot of 25 prompts × 1 provider × 4 rounds = 100 checks. That is 120 times fewer checks with materially less coverage. It does not predict 120 times lower cost, equal confidence or higher speed. At [Claude's published search price](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool), 100 billable searches cost USD 1 plus tokens. Requests and searches differ. Set a hard cap and reserve budget atomically before dispatch.

## 7. What would actually make it faster?

**Product target.** Measure minutes from available data to an editor-approved decision, and the proportion of changes reviewed later. Track time to first usable import separately. A 100× target requires knowing the old time. Thirty minutes divided by 100 is 18 seconds. A human review may dominate that path.

**Service target.** Measure cold and warm browser p50/p95, server time, database time, refresh lag, cost and errors under the same data volume, tenant mix and cache-hit rate. Test page-level correctness and isolation with caching on and off. Precompute only repeated, expensive views during successful imports. Key results by organization, project, property, window, filters, access scope, data revision and metric version. Reauthorize reads. Invalidate on edits, disconnect and deletion. Keep the live request independent of external model calls.

**Mathematical limit.** If a perfectly optimised step took 90% of sequential elapsed time, the untouched 10% still limits improvement to 10×. A 100× total gain requires eliminating at least 99% of original time or changing the workflow. Removing low-value work can be more useful than speeding it up.

## 8. Replacement instruction for the implementation agent

If the owner adopts this review, use these instructions in place of the earlier directive to implement six phases without stopping.

1. Inspect the repository and existing measurements. Protect uncommitted work. If no project exists, do the comparison with authorised exports before creating a repository.
2. Complete one page review against the existing workflow. Record dates, evidence IDs, minutes, cost and what changed in the decision. Without authorised inputs, mark the pilot blocked. Do not fill in fictional customer results.
3. Return a decision to adopt an existing tool, extend it, build the narrow workflow, or stop. Include the strongest evidence against your recommendation. Do not provision infrastructure, purchase access, change a live site, contact customers or activate billing as part of this review.
4. If the owner selects the smaller design and the pilot passes, build one tested path from identity through tenant-scoped import, review, recorded change and follow-up. Keep local, mocked, live and deployed results separate. Missing permissions or low data volume must remain visible. A report with no defensible action is a valid result.

## Appendix · Reproducible local test

Run `python3 benchmark.py` with a standard Python 3.10+ install including SQLite. The benchmark simulates a fixed top-ten page loss report over two consecutive 28-day windows. It compares repeating the indexed-source aggregation with computing the identical top ten once and reading the prepared rows. Daily rows are synthetic, dense and seeded. An extra organization is filtered by SQL. This is not a PostgreSQL RLS test. Each measured batch pays for rebuilding the prepared result once. Both approaches start with the daily input already loaded.

| Pages | Repeated reads per refresh | Recompute each time | Refresh once and read | Ratio |
|---:|---:|---:|---:|---:|
| 1,000 | 1 | 12.121 ms | 11.745 ms | 1.03× |
| 1,000 | 10 | 120.178 ms | 12.408 ms | 9.69× |
| 1,000 | 200 | 2,324.257 ms | 12.172 ms | 190.96× |
| 5,000 | 1 | 53.178 ms | 87.964 ms | 0.60× |
| 5,000 | 10 | 595.389 ms | 58.565 ms | 10.17× |

**Interpretation.** These are ratios of median batch times over seven paired runs, alternating order. Timing is noisy on shared hardware. The 200-read case is a deliberate high-reuse stress test. It does not represent observed traffic. The script also measures individual operations and prints modeled scenarios separately. It checks result equality and proves a corrected source row makes the snapshot stale until refresh. It does not measure GSC, AWS, Rust, Next.js, PostgreSQL, browser time, production concurrency, user demand or a language comparison. For a low-reuse workload, start with plain SQL.

### Captured output

```text
x86_64 3.12.16 SQLite 3.55.0 repeats 31
Arithmetic and join examples passed.

100 pages, 5,600 target rows
Measured   1 read(s), 7 paired batches, median direct=1.133 ms, build + read=1.180 ms, 0.96x
Measured  10 read(s), 7 paired batches, median direct=13.477 ms, build + read=1.158 ms, 11.64x
Matched output each time. Staleness and refresh verified.
aggregate        median=1.025946 ms  p95=3.832752 ms
read snapshot    median=0.009987 ms  p95=0.046427 ms
build snapshot   median=1.128994 ms  p95=2.908772 ms
Read only ratio 102.7x. Below are modeled batch ratios including one build.
   1 identical reads per update: 0.901x
  10 identical reads per update: 8.349x
 100 identical reads per update: 48.219x
1000 identical reads per update: 92.295x
Scenario with 1 ms other work per request, snapshot ready: 2.006x
Scenario with 10 ms other work per request, snapshot ready: 1.101x
Scenario with 50 ms other work per request, snapshot ready: 1.020x

1000 pages, 56,000 target rows
Measured   1 read(s), 7 paired batches, median direct=12.121 ms, build + read=11.745 ms, 1.03x
Measured  10 read(s), 7 paired batches, median direct=120.178 ms, build + read=12.408 ms, 9.69x
Measured 200 read(s), 7 paired batches, median direct=2324.257 ms, build + read=12.172 ms, 190.96x
Matched output each time. Staleness and refresh verified.
aggregate        median=12.040594 ms  p95=14.544912 ms
read snapshot    median=0.015717 ms  p95=0.019692 ms
build snapshot   median=12.362215 ms  p95=14.322839 ms
Read only ratio 766.1x. Below are modeled batch ratios including one build.
   1 identical reads per update: 0.973x
  10 identical reads per update: 9.618x
 100 identical reads per update: 86.412x
1000 identical reads per update: 428.808x
Scenario with 1 ms other work per request, snapshot ready: 12.839x
Scenario with 10 ms other work per request, snapshot ready: 2.201x
Scenario with 50 ms other work per request, snapshot ready: 1.240x

5000 pages, 280,000 target rows
Measured   1 read(s), 7 paired batches, median direct=53.178 ms, build + read=87.964 ms, 0.60x
Measured  10 read(s), 7 paired batches, median direct=595.389 ms, build + read=58.565 ms, 10.17x
Matched output each time. Staleness and refresh verified.
aggregate        median=46.067453 ms  p95=57.957441 ms
read snapshot    median=0.025272 ms  p95=0.030365 ms
build snapshot   median=45.768954 ms  p95=62.463330 ms
Read only ratio 1822.9x. Below are modeled batch ratios including one build.
   1 identical reads per update: 1.006x
  10 identical reads per update: 10.010x
 100 identical reads per update: 95.385x
1000 identical reads per update: 648.463x
Scenario with 1 ms other work per request, snapshot ready: 45.907x
Scenario with 10 ms other work per request, snapshot ready: 5.593x
Scenario with 50 ms other work per request, snapshot ready: 1.920x

```
