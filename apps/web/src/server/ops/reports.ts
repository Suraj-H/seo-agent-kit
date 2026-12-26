import "server-only";
import { z } from "zod";
import { fill, templates } from "@/shared/recommend";
import { audit, many, one, type Tenant, tenant, tenantSnapshot } from "../db";
import { AppError } from "../errors";
import { findImport, type PageRow, type ReviewPage, reviewPage, type Summary, summarize } from "./imports";
import { recommendationsFor } from "./recommendations";

export type ReportBody = {
  format: "report-2";
  cutoff: string;
  source: Record<string, unknown>;
  summary: Pick<Summary, "pages" | "declines" | "excluded"> & Partial<Summary>;
  /** Reports saved before end dates existed have neither of the two extra fields. */
  pages: (PageRow & Partial<ReviewPage>)[];
  pagesIncluded: string;
  recommendations: {
    page: string;
    title: string;
    text: string;
    next: string;
    facts: Record<string, number>;
    missing: string[];
    decision: string | null;
    decisionReason: string | null;
    otherCause: string | null;
  }[];
  reviews: {
    page: string;
    windowStart: string;
    windowEnd: string;
    version: number;
    decision: string;
    reason: string;
    alternative: string;
    observation: string;
    publishedAt: string | null;
    outcome: string | null;
    limitations: string | null;
  }[];
  notes: string[];
};
export type ReportRow = { id: string; title: string; cutoff: Date; expires_at: Date };
const PAGES = 200;

/** Copies the evidence as it is now. Later imports or reviews never change a saved report. */
export const createReport = async (t: Tenant, project: string, raw: unknown) => {
  const v = z.object({ title: z.string().trim().min(1, "Enter a title.").max(200), importId: z.uuid() }).parse(raw);
  return tenantSnapshot(t, async (db) => {
    const source = await findImport(db, project, v.importId);
    if (!source || !["published", "superseded"].includes(source.state))
      throw new AppError("conflict", "This import is not ready for a report.");
    const summary = await summarize(db, source.id);
    const pages = (
      await many<Parameters<typeof reviewPage>[0]>(
        db,
        `select * from app.review_pages($1) order by finished, loss is null, loss desc, page limit ${PAGES}`,
        [source.id],
      )
    ).map(reviewPage);
    const reviews = await many<ReportBody["reviews"][number]>(
      db,
      `select r.page, i.current_start "windowStart", i.current_end "windowEnd", v.version, v.decision, v.reason, v.alternative_explanation alternative, v.observation, p.published_at "publishedAt", o.result outcome, o.limitations
       from app.reviews r join app.imports i on i.id = r.import_id join lateral (select * from app.review_versions where review_id = r.id order by version desc limit 1) v on true
       left join lateral (select id, published_at from app.publications where review_id = r.id order by published_at desc limit 1) p on true
       left join lateral (select result, limitations from app.outcomes where publication_id = p.id order by id desc limit 1) o on true
       -- Earlier decisions for the same dates, and earlier published edits, still matter to the reader.
       where r.import_id = $1 or (r.project_id = $2 and i.current_end <= $3 and (p.id is not null or (i.previous_start, i.current_end) = ($4, $3)))
       order by r.import_id = $1 desc, i.current_end desc, r.page limit ${PAGES}`,
      [source.id, project, source.current_end, source.previous_start],
    );
    const total = summary.pages + summary.finished;
    const { created_at: _, id, ...declared } = source;
    const body: ReportBody = {
      format: "report-2",
      cutoff: new Date().toISOString(),
      source: { importId: id, ...declared },
      summary,
      pages,
      pagesIncluded: total > PAGES ? `The first ${PAGES} of ${total} pages, largest loss first and finished pages last.` : "All pages.",
      recommendations: (await recommendationsFor(db, source.id)).map((r) => ({
        page: r.page,
        title: templates[r.rule].title,
        text: fill(templates[r.rule].text, r.facts),
        otherCause: r.explanation,
        next: templates[r.rule].next,
        facts: r.facts,
        missing: r.sources_missing,
        decision: r.decision,
        decisionReason: r.decision_reason,
      })),
      reviews,
      notes: [
        "Google AI clicks are part of overall clicks and are never added to them.",
        "A missing row means unknown, not zero.",
        "A change after an edit does not prove that the edit caused it.",
      ],
    };
    const report = await one<{ id: string }>(
      db,
      "insert into app.reports (organization_id, project_id, title, import_id, body, created_by) values ($1, $2, $3, $4, $5, $6) returning id",
      [t.org, project, v.title, source.id, JSON.stringify(body), t.user.id],
    );
    await audit(db, "report.create", report.id, project);
    return report.id;
  });
};

export const listReports = (t: Tenant, project: string) =>
  tenant(t, (db) =>
    many<ReportRow>(
      db,
      "select id, title, cutoff, expires_at from app.reports where project_id = $1 and expires_at > now() order by id desc limit 100",
      [project],
    ),
  );
export const getReport = (t: Tenant, project: string, id: string) =>
  tenant(t, (db) =>
    one<ReportRow & { body: ReportBody }>(
      db,
      "select id, title, cutoff, expires_at, body from app.reports where project_id = $1 and id = $2 and expires_at > now()",
      [project, id],
    ),
  );
export const removeReport = (t: Tenant, project: string, id: string) =>
  tenant(t, async (db) => {
    await one(db, "delete from app.reports where project_id = $1 and id = $2 returning id", [project, id]);
    await audit(db, "report.delete", id, project);
  });

/** A leading =, +, -, @, tab or return would run as a formula in a spreadsheet, so such text gets a quote mark. */
export function csvCell(value: string | number | null): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
export function reportCsv(body: ReportBody): string {
  const side = (s: PageRow["previous"]) => [s?.clicks ?? null, s?.impressions ?? null];
  const header = [
    "page",
    "previous_clicks",
    "previous_impressions",
    "current_clicks",
    "current_impressions",
    "ai_previous_clicks",
    "ai_previous_impressions",
    "ai_current_clicks",
    "ai_current_impressions",
    "click_loss",
    "status",
    "ends_on",
    "finished",
    "previous_start",
    "previous_end",
    "current_start",
    "current_end",
  ];
  const dates = ["previous_start", "previous_end", "current_start", "current_end"].map((k) => String(body.source[k]));
  return [
    header,
    ...body.pages.map((p) => [
      p.page,
      ...side(p.previous),
      ...side(p.current),
      ...side(p.aiPrevious),
      ...side(p.aiCurrent),
      p.loss,
      p.status,
      p.endsOn ?? null,
      p.finished === undefined ? null : p.finished ? "yes" : "no",
      ...dates,
    ]),
  ]
    .map((r) => r.map(csvCell).join(","))
    .join("\r\n");
}

const EXPORT_TABLES = [
  "sites",
  "imports",
  "page_facts",
  "query_facts",
  "property_totals",
  "ga4_facts",
  "page_dates",
  "snapshots",
  "snapshot_findings",
  "questions",
  "answers",
  "reviews",
  "review_versions",
  "publications",
  "outcomes",
  "brands",
  "prompts",
  "runs",
  "observations",
  "observation_brands",
  "observation_sources",
  "recommendations",
  "recommendation_decisions",
  "reports",
] as const;
export const EXPORT_ROWS = 100_000;

/** All of one project's business data for its owner. Credentials, job internals and other members' identities are left out. */
export const exportProject = (t: Tenant, project: string) =>
  tenantSnapshot(t, async (db) => {
    if (!(await one<{ ok: boolean }>(db, "select app.can('owner') ok")).ok)
      throw new AppError("forbidden", "Only an owner can export a project.");
    const { name } = await one<{ name: string }>(db, "select name from app.projects where id = $1", [project]);
    const tables: Record<string, unknown[]> = {};
    const truncated: string[] = [];
    for (const table of EXPORT_TABLES) {
      const rows = await many<{ row: Record<string, unknown> }>(
        db,
        `select to_jsonb(x) - array['organization_id', 'created_by', 'reviewed_by', 'recorded_by', 'decided_by', 'page_key', 'row_key'] row from app.${table} x where project_id = $1 order by ctid limit ${EXPORT_ROWS + 1}`,
        [project],
      );
      if (rows.length > EXPORT_ROWS) truncated.push(table);
      tables[table] = rows.slice(0, EXPORT_ROWS).map((r) => r.row);
    }
    // Some providers allow showing an answer here but not taking it out.
    const locked = await many<{ id: string }>(
      db,
      `select o.id from app.observations o join app.runs r on r.id = o.run_id join app.provider_modes m on m.provider = o.provider and m.mode = o.mode
       where o.project_id = $1 and r.transport = 'live' and not m.may_export`,
      [project],
    );
    const isLocked = new Set(locked.map((o) => o.id));
    const table = (name: string) => tables[name] as Record<string, unknown>[];
    for (const o of table("observations")) if (isLocked.has(o.id as string)) o.answer = null;
    for (const b of table("observation_brands")) if (isLocked.has(b.observation_id as string)) b.passage = null;
    tables.observation_sources = table("observation_sources").filter((s) => !isLocked.has(s.observation_id as string));
    await audit(db, "project.export", project, project);
    const withheld = { reason: "The provider's terms do not allow export of answer text and sources.", observations: [...isLocked] };
    return { format: "project-export-2", project: name, exportedAt: new Date().toISOString(), truncated, withheld, tables };
  });
