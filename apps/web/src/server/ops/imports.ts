import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { audit, type Db, many, one, type Tenant, tenant } from "../db";
import { AppError } from "../errors";

export const MAX_CSV_BYTES = 5 * 1024 * 1024;
const day = z.iso.date("Use dates such as 2026-11-02.");
const window = z.tuple([day, day]);
const text = (max: number) => z.string().trim().min(1).max(max);

/** The declaration that comes with a CSV. The Rust worker checks the rows. The database checks the windows again. */
export const manifestSchema = z
  .strictObject({
    site: z.url(),
    label: z.enum(["SYNTHETIC", "AUTHORISED"], "The label must be SYNTHETIC or AUTHORISED."),
    property: text(200),
    timezone: z.literal("America/Los_Angeles", "Search Console exports use the America/Los_Angeles time zone."),
    type: z.literal("web", "Only the Web search type is supported."),
    grain: z.literal("page", "Only page reports are supported."),
    filters: text(1000),
    previous: window,
    current: window,
    final: z.literal(true, "Only final data can be compared."),
    coverage: z.enum(["partial", "complete"]),
    exported: day,
    revision: text(200),
  })
  .superRefine((m, ctx) => {
    const days = (v: string) => Date.parse(v) / 86_400_000;
    const [[a, b], [c, d]] = [m.previous.map(days), m.current.map(days)] as [[number, number], [number, number]];
    if (!(a <= b && b < c && c <= d && b - a === d - c && (c - a) % 7 === 0)) {
      ctx.addIssue({ code: "custom", message: "The two windows must have the same length, start on the same weekday and not overlap." });
    }
    if (days(m.exported) <= d)
      ctx.addIssue({ code: "custom", message: "The export date must be after the last day of the current window." });
    // Fourteen hours cover every time zone, so today is accepted everywhere.
    if (Date.parse(m.exported) > Date.now() + 14 * 3_600_000)
      ctx.addIssue({ code: "custom", message: "The export date is in the future. Check the year in the periods file." });
  });

export type ImportRow = {
  id: string;
  source: "gsc_csv" | "gsc_api" | "ga4_api";
  label: string;
  property: string;
  filters: string;
  time_zone: string;
  grain: string;
  previous_start: string;
  previous_end: string;
  current_start: string;
  current_end: string;
  coverage: string;
  exported_on: string;
  source_revision: string;
  revision: number;
  state: "staged" | "published" | "superseded" | "failed" | "withdrawn";
  notes: string[];
  created_at: Date;
  input_sha256: string;
};
const columns = `id, source, label, property, filters, time_zone, grain, previous_start, previous_end, current_start, current_end, coverage,
  exported_on, source_revision, revision, state, notes, created_at, input_sha256`;

export async function uploadImport(
  t: Tenant,
  project: string,
  manifestText: string,
  csv: Buffer,
): Promise<{ id: string; job: string | null }> {
  let raw: unknown;
  try {
    raw = JSON.parse(manifestText);
  } catch {
    throw new AppError("invalid", "The periods file is not valid JSON.");
  }
  const m = manifestSchema.parse(raw);
  if (!csv.length) throw new AppError("invalid", "The pages file is empty.");
  if (csv.length > MAX_CSV_BYTES) throw new AppError("invalid", "The pages file is larger than 5 MB.");
  const sha = createHash("sha256").update(JSON.stringify(m)).update("\0").update(csv).digest("hex");
  return tenant(t, async (db) => {
    const site = await one<{ id: string; origin: string }>(
      db,
      `select s.id, s.origin from app.sites s join app.projects p on p.id = s.project_id where s.project_id = $1 and p.archived_at is null order by s.created_at, s.id limit 1`,
      [project],
    );
    if (new URL(m.site).origin !== site.origin || !["", "/"].includes(new URL(m.site).pathname)) {
      throw new AppError("invalid", `The periods file is for ${m.site}, but this project is for ${site.origin}.`);
    }
    await db.query("select pg_advisory_xact_lock(hashtextextended($1, 1))", [site.id]);
    const same = await db.query(
      "select id from app.imports where site_id = $1 and source = 'gsc_csv' and input_sha256 = $2 and state in ('staged', 'published')",
      [site.id, sha],
    );
    if (same.rows[0]) return { id: same.rows[0].id as string, job: null };
    const { id } = await one<{ id: string }>(
      db,
      `insert into app.imports (organization_id, project_id, site_id, source, label, property, search_type, grain, filters, time_zone,
         previous_start, previous_end, current_start, current_end, coverage, exported_on, source_revision, input_sha256, revision, created_by)
       values ($1, $2, $3, 'gsc_csv', $4, $5::text, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
         1 + coalesce((select max(revision) from app.imports where site_id = $3 and source = 'gsc_csv' and property = $5::text and previous_start = $10 and current_end = $13), 0), $18)
       returning id`,
      [
        t.org,
        project,
        site.id,
        m.label,
        m.property,
        m.type,
        m.grain,
        m.filters,
        m.timezone,
        ...m.previous,
        ...m.current,
        m.coverage,
        m.exported,
        m.revision,
        sha,
        t.user.id,
      ],
    );
    await db.query("insert into app.import_payloads (organization_id, project_id, site_id, import_id, csv) values ($1, $2, $3, $4, $5)", [
      t.org,
      project,
      site.id,
      id,
      csv,
    ]);
    const job = await one<{ id: string }>(
      db,
      "insert into app.jobs (organization_id, project_id, kind, dedupe_key, payload, created_by) values ($1, $2, 'import', $3::text, jsonb_build_object('importId', $3::text), $4) returning id",
      [t.org, project, id, t.user.id],
    );
    await audit(db, "import.upload", id, project, { label: m.label });
    return { id, job: job.id };
  });
}

export const withdrawImport = (t: Tenant, id: string) => tenant(t, (db) => db.query("select app.withdraw_import($1)", [id]));

export const listImports = (t: Tenant, project: string) =>
  tenant(t, (db) => many<ImportRow>(db, `select ${columns} from app.imports where project_id = $1 order by id desc limit 50`, [project]));

export async function findImport(
  db: Db,
  project: string,
  id: string | undefined,
  sources = ["gsc_csv", "gsc_api"],
): Promise<ImportRow | null> {
  const rows = id
    ? await many<ImportRow>(db, `select ${columns} from app.imports where project_id = $1 and id = $2 and source = any($3)`, [
        project,
        id,
        sources,
      ])
    : await many<ImportRow>(
        db,
        `select ${columns} from app.imports where project_id = $1 and state = 'published' and source = any($2)
         order by label = 'AUTHORISED' desc, current_end desc, id desc limit 1`,
        [project, sources],
      );
  if (id && !rows[0]) throw new AppError("not_found", "This item was not found.");
  return rows[0] ?? null;
}

export type Side = { clicks: number; impressions: number; row: number } | null;
export type PageRow = {
  page: string;
  previous: Side;
  current: Side;
  aiPrevious: Side;
  aiCurrent: Side;
  loss: number | null;
  status: string;
};
type Raw = Record<string, number | string | null>;
export function pageRow(r: Raw): PageRow {
  const side = (p: string): Side =>
    r[`${p}_clicks`] === null
      ? null
      : { clicks: r[`${p}_clicks`] as number, impressions: r[`${p}_impressions`] as number, row: r[`${p}_row`] as number };
  return {
    page: r.page as string,
    previous: side("previous"),
    current: side("current"),
    aiPrevious: side("ai_previous"),
    aiCurrent: side("ai_current"),
    loss: r.loss as number | null,
    status: r.status as string,
  };
}

/** A page with its end date, if the customer gave one. */
export type ReviewPage = PageRow & { endsOn: string | null; finished: boolean };
export const reviewPage = (r: Raw & { finished: boolean }): ReviewPage => ({
  ...pageRow(r),
  endsOn: r.ends_on as string | null,
  finished: r.finished,
});

/** The first three count pages that are not finished. `dated` is how many of those have an end date. */
export type Summary = {
  pages: number;
  declines: number;
  excluded: number;
  dated: number;
  finished: number;
  finishedDeclines: number;
};
export const summarize = (db: Db, importId: string) =>
  one<Summary>(
    db,
    `select count(*) filter (where not finished) pages, count(*) filter (where not finished and status = 'Review decline') declines,
       count(*) filter (where not finished and loss is null) excluded, count(ends_on) filter (where not finished) dated,
       count(*) filter (where finished) finished, count(*) filter (where finished and status = 'Review decline') "finishedDeclines"
     from app.review_pages($1)`,
    [importId],
  );
const PAGE = 50;
const LAST = "9223372036854775807";

/** Largest loss first, then address. Pages that cannot be compared come last. */
export const compare = (t: Tenant, project: string, importId?: string, cursor?: string, finished = false) =>
  tenant(t, async (db) => {
    const source = await findImport(db, project, importId);
    if (!source) return null;
    let after: [string, string] = ["-9223372036854775808", ""];
    if (cursor) {
      try {
        after = z.tuple([z.string().regex(/^-?\d{1,19}$/), z.string()]).parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));
      } catch {
        throw new AppError("invalid", "This page link is not valid.");
      }
    }
    const rows = await many<Raw & { k: string; finished: boolean }>(
      db,
      `select * from (select c.*, coalesce(-loss, ${LAST})::text k from app.review_pages($1) c where finished = $4) x
     where (k::bigint, page) > ($2::bigint, $3) order by k::bigint, page limit ${PAGE + 1}`,
      [source.id, ...after, finished],
    );
    const last = rows[PAGE - 1];
    return {
      source,
      summary: await summarize(db, source.id),
      rows: rows.slice(0, PAGE).map(reviewPage),
      next: rows.length > PAGE && last ? Buffer.from(JSON.stringify([last.k, last.page])).toString("base64url") : null,
    };
  });

export type QueryRow = {
  query: string;
  previous: number | null;
  current: number | null;
  previous_impressions: number | null;
  current_impressions: number | null;
};
export type Sessions = {
  source: ImportRow;
  previous: { sessions: number; key_events: number } | null;
  current: { sessions: number; key_events: number } | null;
};

/** Everything recorded about one page. Search and Analytics numbers stay in separate groups. */
export async function pageEvidence(db: Db, project: string, source: ImportRow, page: string) {
  const row = await one<Raw>(db, "select * from app.compare_pages($1) where page = $2", [source.id, page]);
  const queries = await many<QueryRow>(
    db,
    `select query, max(clicks) filter (where period = 'previous') previous, max(clicks) filter (where period = 'current') current,
       max(impressions) filter (where period = 'previous') previous_impressions, max(impressions) filter (where period = 'current') current_impressions
     from app.query_facts where import_id = $1 and md5(page) = md5($2) and page = $2 group by query
     order by coalesce(max(clicks) filter (where period = 'previous'), 0) - coalesce(max(clicks) filter (where period = 'current'), 0) desc, query limit 20`,
    [source.id, page],
  );
  const ga4 = await findImport(db, project, undefined, ["ga4_api"]);
  const facts = ga4
    ? await many<{ period: string; sessions: number; key_events: number }>(
        db,
        "select period, sessions, key_events from app.ga4_facts where import_id = $1 and page = $2",
        [ga4.id, page],
      )
    : [];
  const inPeriod = (wanted: string) => {
    const found = facts.find((f) => f.period === wanted);
    return found ? { sessions: found.sessions, key_events: found.key_events } : null;
  };
  const dated = await many<{ ends_on: string }>(
    db,
    "select ends_on from app.page_dates where site_id = (select site_id from app.imports where id = $1) and page_key = md5($2) and page = $2",
    [source.id, page],
  );
  const sessions: Sessions | null = ga4 ? { source: ga4, previous: inPeriod("previous"), current: inPeriod("current") } : null;
  return { row: pageRow(row), queries, sessions, endsOn: dated[0]?.ends_on ?? null };
}

export type Day = { day: string; scope: "overall" | "generativeAi"; clicks: number; impressions: number };
/** Property totals from their own request. Null when this import has none, which is normal for a CSV. */
export const propertyTotals = (t: Tenant, importId: string) =>
  tenant(t, async (db) => {
    const days = await many<Day>(
      db,
      "select day, scope, clicks, impressions from app.property_totals where import_id = $1 order by day, scope",
      [importId],
    );
    return days.length ? days : null;
  });
