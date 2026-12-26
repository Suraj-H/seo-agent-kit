import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { audit, type Db, many, one, type Tenant, tenant } from "../db";
import { AppError } from "../errors";

export type Snapshot = {
  id: string;
  page: string;
  version: number;
  captured_on: string;
  media_type: string;
  rendering: string;
  extracted_text: string | null;
  rule_version: string | null;
  failed: boolean;
  extraction: {
    title?: string | null;
    description?: string | null;
    canonical?: string | null;
    headings?: { level: number; text: string }[];
  } | null;
  created_at: Date;
};
export type Finding = { rule: string; result: "pass" | "attention" | "unknown"; evidence: string };
export type Question = {
  id: string;
  text: string;
  page: string;
  origin: string;
  status: string | null;
  passage: string | null;
  snapshot_id: string | null;
  snapshot_version: number | null;
  reviewed_at: Date | null;
  latest_version: number | null;
};

const siteOf = (db: Db, project: string) =>
  one<{ id: string; origin: string }>(db, "select id, origin from app.sites where project_id = $1 order by created_at, id limit 1", [
    project,
  ]);

export function checkPage(page: string, origin: string): string {
  try {
    const url = new URL(page.trim());
    if (url.origin === origin && !url.username && !url.hash && !/\s/.test(page.trim())) return page.trim();
  } catch {
    /* Reported below. */
  }
  throw new AppError("invalid", `Enter a full page address on ${origin}, without a # part.`);
}

export const addSnapshot = async (t: Tenant, project: string, raw: unknown) => {
  const v = z
    .object({
      page: z.string().max(4000),
      capturedOn: z.iso.date("Enter the date you saved the page."),
      mediaType: z.enum(["text/html", "text/plain"]),
      rendering: z.enum(["complete", "source_only", "unknown"]),
      body: z.string().min(1, "Add the page content.").max(1_000_000, "The page is larger than 1,000,000 characters."),
    })
    .parse(raw);
  if (v.body.includes("\0")) throw new AppError("invalid", "The file is not a text page.");
  if (Date.parse(v.capturedOn) > Date.now() + 86_400_000) throw new AppError("invalid", "The capture date cannot be in the future.");
  return tenant(t, async (db) => {
    const site = await siteOf(db, project);
    const page = checkPage(v.page, site.origin);
    await db.query("select pg_advisory_xact_lock(hashtextextended($1, 2))", [site.id + page]);
    const sha = createHash("sha256").update(v.body).digest("hex");
    const { id } = await one<{ id: string }>(
      db,
      `insert into app.snapshots (organization_id, project_id, site_id, page, version, captured_on, media_type, rendering, body, body_sha256, created_by)
       values ($1, $2, $3, $4, 1 + coalesce((select max(version) from app.snapshots where site_id = $3 and page = $4), 0), $5, $6, $7, $8, $9, $10) returning id`,
      [t.org, project, site.id, page, v.capturedOn, v.mediaType, v.rendering, v.body, sha, t.user.id],
    );
    await db.query(
      "insert into app.jobs (organization_id, project_id, kind, dedupe_key, payload, created_by) values ($1, $2, 'inspect_snapshot', $3::text, jsonb_build_object('snapshotId', $3::text), $4)",
      [t.org, project, id, t.user.id],
    );
    await audit(db, "snapshot.add", id, project);
    return id;
  });
};

const failed = `s.rule_version is null and not exists (select from app.jobs j where j.kind = 'inspect_snapshot' and j.dedupe_key = s.id::text and j.status in ('queued', 'running')) failed`;
const fields = `s.id, s.page, s.version, s.captured_on, s.media_type, s.rendering, s.extracted_text, s.extraction, s.rule_version, s.created_at, ${failed}`;
export const listSnapshots = (t: Tenant, project: string) =>
  tenant(t, (db) =>
    many<Omit<Snapshot, "extracted_text" | "extraction"> & { attention: number }>(
      db,
      `select s.id, s.page, s.version, s.captured_on, s.media_type, s.rendering, s.rule_version, s.created_at, ${failed},
     (select count(*) from app.snapshot_findings f where f.snapshot_id = s.id and f.result = 'attention') attention
   from app.snapshots s where s.project_id = $1 order by s.page, s.version desc limit 200`,
      [project],
    ),
  );

export const getSnapshot = (t: Tenant, project: string, id: string) =>
  tenant(t, async (db) => ({
    snapshot: await one<Snapshot>(db, `select ${fields} from app.snapshots s where s.project_id = $1 and s.id = $2`, [project, id]),
    findings: await many<Finding>(
      db,
      "select rule, result, evidence from app.snapshot_findings where snapshot_id = $1 order by result = 'attention' desc, result = 'unknown' desc, rule",
      [id],
    ),
  }));

export const addQuestion = async (t: Tenant, project: string, raw: unknown) => {
  const v = z
    .object({
      text: z.string().trim().min(3, "Enter the question.").max(1000),
      page: z.string().max(4000),
      origin: z.enum(["manual", "search_query"]).default("manual"),
    })
    .parse(raw);
  return tenant(t, async (db) => {
    const site = await siteOf(db, project);
    return (
      await one<{ id: string }>(
        db,
        "insert into app.questions (organization_id, project_id, site_id, text, page, origin, created_by) values ($1, $2, $3, $4, $5, $6, $7) returning id",
        [t.org, project, site.id, v.text, checkPage(v.page, site.origin), v.origin, t.user.id],
      )
    ).id;
  });
};
export const removeQuestion = (t: Tenant, project: string, id: string) =>
  tenant(t, (db) => one(db, "delete from app.questions where project_id = $1 and id = $2 returning id", [project, id]));

/** Browsers send CRLF line ends. Saved page text uses LF, and the match is word for word. */
export const passage = z
  .string()
  .transform((v) => v.replaceAll("\r\n", "\n").trim())
  .pipe(z.string().max(5000))
  .default("");

export const answerQuestion = async (t: Tenant, project: string, raw: unknown) => {
  const v = z
    .object({
      questionId: z.uuid(),
      snapshotId: z.uuid("Choose a snapshot of this page."),
      status: z.enum(["covered", "partial", "missing", "unknown"]),
      passage,
    })
    .parse(raw);
  const needsPassage = v.status === "covered" || v.status === "partial";
  if (needsPassage && !v.passage) throw new AppError("invalid", "Copy the exact passage that answers the question.");
  return tenant(t, async (db) => {
    const { id } = await one<{ id: string }>(
      db,
      `insert into app.answers (organization_id, project_id, site_id, question_id, snapshot_id, status, passage, reviewed_by)
       select organization_id, project_id, site_id, id, $2, $3, $4, $5 from app.questions where id = $1 and project_id = $6 returning id`,
      [v.questionId, v.snapshotId, v.status, needsPassage ? v.passage : null, t.user.id, project],
    );
    await audit(db, "answer.review", v.questionId, project, { status: v.status });
    return id;
  });
};

export const listQuestions = (t: Tenant, project: string) =>
  tenant(t, (db) =>
    many<Question>(
      db,
      `select q.id, q.text, q.page, q.origin, a.status, a.passage, a.snapshot_id, s.version snapshot_version, a.reviewed_at,
     (select max(version) from app.snapshots x where x.site_id = q.site_id and x.page = q.page) latest_version
   from app.questions q left join lateral (select * from app.answers where question_id = q.id order by id desc limit 1) a on true
   left join app.snapshots s on s.id = a.snapshot_id where q.project_id = $1 order by q.page, q.text limit 500`,
      [project],
    ),
  );

/** Coverage counts answered questions only. Unknown and unreviewed questions are shown beside it, never as gaps. */
export function coverage(questions: Pick<Question, "status">[]) {
  const count = (s: string | null) => questions.filter((q) => q.status === s).length;
  const covered = count("covered");
  const evaluated = covered + count("partial") + count("missing");
  return {
    covered,
    partial: count("partial"),
    missing: count("missing"),
    unknown: count("unknown"),
    unreviewed: count(null),
    evaluated,
    share: evaluated ? covered / evaluated : null,
  };
}

/** Real searches for a page that no question covers yet. They are candidates, not proven questions. */
export const questionCandidates = (t: Tenant, project: string) =>
  tenant(t, (db) =>
    many<{ page: string; query: string; impressions: number }>(
      db,
      `select f.page, f.query, f.impressions from app.query_facts f join app.imports i on i.id = f.import_id
   where i.project_id = $1 and i.state = 'published' and f.period = 'current'
     and i.id = (select id from app.imports where project_id = $1 and source = 'gsc_api' and state = 'published' order by current_end desc, id desc limit 1)
     and f.query ~* '^(how|what|why|when|where|who|which|can|do|does|is|are|should|will)\\M'
     and not exists (select from app.questions q where q.project_id = $1 and q.page = f.page and lower(q.text) = lower(f.query))
   order by f.impressions desc, f.query limit 20`,
      [project],
    ),
  );
