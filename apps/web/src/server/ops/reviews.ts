import "server-only";
import { z } from "zod";
import { audit, type Db, many, one, type Tenant, tenant } from "../db";
import { AppError } from "../errors";
import { once } from "../request-key";
import { findImport, type ImportRow, type PageRow, pageEvidence, pageRow } from "./imports";

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullable()
    .default(null);
const required = (max: number, message: string) => z.string().trim().min(1, message).max(max);

export const reviewInput = z
  .object({
    requestKey: z.string(),
    importId: z.uuid(),
    page: z.string().min(1).max(4000),
    expectedVersion: z.coerce.number().int().min(0),
    question: z.string().trim().max(1000).default(""),
    snapshotId: z
      .uuid()
      .or(z.literal(""))
      .transform((v) => v || null)
      .nullable()
      .default(null),
    passage: optional(5000),
    answerStatus: z.enum(["covered", "partial", "missing", "unknown"]),
    alternativeExplanation: required(5000, "Write at least one other possible explanation."),
    proposedEdit: optional(5000),
    decision: z.enum(["hold", "leave_unchanged", "propose_edit", "approve_edit", "dismiss"]),
    reason: required(5000, "Write the reason for this decision."),
    measure: z
      .enum(["clicks", "ctr", "sessions", "key_events"])
      .or(z.literal(""))
      .transform((v) => v || null)
      .nullable()
      .default(null),
    guardrail: optional(1000),
    comparisonPages: z
      .string()
      .max(20000)
      .default("")
      .transform((v) =>
        v
          .split("\n")
          .map((l) => l.trim())
          .filter(Boolean),
      ),
    followUpOn: z.iso
      .date()
      .or(z.literal(""))
      .transform((v) => v || null)
      .nullable()
      .default(null),
  })
  .superRefine((v, ctx) => {
    const need = (ok: unknown, message: string) => {
      if (!ok) ctx.addIssue({ code: "custom", message });
    };
    if (v.decision === "propose_edit" || v.decision === "approve_edit") need(v.proposedEdit, "Describe the proposed edit.");
    if (v.decision === "approve_edit")
      need(
        v.measure && v.guardrail && v.followUpOn,
        "Before you approve an edit, choose the measure, the guardrail and the follow-up date.",
      );
    if (v.answerStatus === "covered" || v.answerStatus === "partial")
      need(v.snapshotId && v.passage, "“Covered” and “Partly covered” need a snapshot and the exact passage.");
    if (v.answerStatus === "missing") need(v.snapshotId, "“Missing” needs a snapshot of the complete page.");
    need(v.comparisonPages.length <= 10, "Choose at most 10 comparison pages.");
  });

export type Version = {
  version: number;
  question: string;
  snapshot_id: string | null;
  snapshot_version: number | null;
  passage: string | null;
  answer_status: string;
  observation: string;
  alternative_explanation: string;
  proposed_edit: string | null;
  decision: string;
  reason: string;
  measure: string | null;
  guardrail: string | null;
  comparison_pages: string[];
  follow_up_on: string | null;
  author: string;
  created_at: Date;
};
export type Publication = { id: string; review_version: number; published_at: Date; content_version: string; note: string };
export type Outcome = {
  id: string;
  publication_id: string;
  result: string;
  limitations: string;
  recorded_at: Date;
  follow_up_import_id: string | null;
  measured: PageRow | null;
};

/** Written from the stored rows, so the recorded observation can never disagree with the source. */
function observe(source: ImportRow, row: PageRow): string {
  const side = (s: PageRow["previous"]) =>
    s ? `${s.clicks} clicks from ${s.impressions} impressions (source row ${s.row})` : "no row in the source";
  return `Overall Google search. ${source.previous_start} to ${source.previous_end}: ${side(row.previous)}. ${source.current_start} to ${source.current_end}: ${side(row.current)}. Status: ${row.status}. Import revision ${source.revision}.`;
}

export const saveReview = async (t: Tenant, project: string, raw: unknown) => {
  const { requestKey, ...v } = reviewInput.parse(raw);
  return tenant(t, (db) =>
    once(db, t, requestKey, "review.save", { project, ...v }, async () => {
      const source = await findImport(db, project, v.importId);
      if (!source || source.state === "staged" || source.state === "failed")
        throw new AppError("conflict", "This import is not ready for review.");
      const { row } = await pageEvidence(db, project, source, v.page);
      const { site_id: site } = await one<{ site_id: string }>(db, "select site_id from app.imports where id = $1", [source.id]);
      await db.query(
        "insert into app.reviews (organization_id, project_id, site_id, import_id, page, created_by) values ($1, $2, $3, $4, $5, $6) on conflict (import_id, page) do nothing",
        [t.org, project, site, source.id, v.page, t.user.id],
      );
      const { id } = await one<{ id: string }>(db, "select id from app.reviews where import_id = $1 and page = $2", [source.id, v.page]);
      const { latest } = await one<{ latest: number }>(
        db,
        "select coalesce(max(version), 0)::int latest from app.review_versions where review_id = $1",
        [id],
      );
      if (latest !== v.expectedVersion)
        throw new AppError("conflict", "Someone else saved this review first. Reload the page to see their version.");
      await db.query(
        `insert into app.review_versions (organization_id, project_id, site_id, review_id, version, question, snapshot_id, passage, answer_status, observation,
         alternative_explanation, proposed_edit, decision, reason, measure, guardrail, comparison_pages, follow_up_on, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
        [
          t.org,
          project,
          site,
          id,
          latest + 1,
          v.question,
          v.snapshotId,
          v.passage,
          v.answerStatus,
          observe(source, row),
          v.alternativeExplanation,
          v.proposedEdit,
          v.decision,
          v.reason,
          v.measure,
          v.guardrail,
          v.comparisonPages,
          v.followUpOn,
          t.user.id,
        ],
      );
      await audit(db, `review.${v.decision}`, id, project, { version: latest + 1 });
      return { id, version: latest + 1 };
    }),
  );
};

/** Both windows come from one import, so they have the same length, property and filters. */
async function measure(db: Db, importId: string | null, page: string): Promise<PageRow | null> {
  if (!importId) return null;
  const rows = await many<Parameters<typeof pageRow>[0]>(db, "select * from app.compare_pages($1) where page = $2", [importId, page]);
  return rows[0] ? pageRow(rows[0]) : null;
}

export const getPageReview = (t: Tenant, project: string, importId: string, page: string) =>
  tenant(t, async (db) => {
    const source = await findImport(db, project, importId);
    if (!source) throw new AppError("not_found", "This item was not found.");
    const evidence = await pageEvidence(db, project, source, page);
    const review = (await many<{ id: string }>(db, "select id from app.reviews where import_id = $1 and page = $2", [source.id, page]))[0];
    const versions = review
      ? await many<Version>(
          db,
          `select v.*, s.version snapshot_version, coalesce(m.email, 'former member') author from app.review_versions v
     left join app.snapshots s on s.id = v.snapshot_id left join app.memberships m on m.user_id = v.created_by and m.organization_id = v.organization_id
     where v.review_id = $1 order by v.version desc`,
          [review.id],
        )
      : [];
    const publications = review
      ? await many<Publication>(
          db,
          "select id, review_version, published_at, content_version, note from app.publications where review_id = $1 order by published_at desc",
          [review.id],
        )
      : [];
    const saved = await many<Omit<Outcome, "measured">>(
      db,
      "select id, publication_id, result, limitations, recorded_at, follow_up_import_id from app.outcomes where publication_id = any($1) order by id desc",
      [publications.map((p) => p.id)],
    );
    const outcomes: Outcome[] = [];
    for (const o of saved) outcomes.push({ ...o, measured: await measure(db, o.follow_up_import_id, page) });
    const snapshots = await many<{ id: string; version: number; captured_on: string; rendering: string; extracted_text: string | null }>(
      db,
      "select id, version, captured_on, rendering, extracted_text from app.snapshots where project_id = $1 and page = $2 order by version desc limit 5",
      [project, page],
    );
    const followUps = await many<ImportRow>(
      db,
      "select id, current_start, current_end, previous_start, previous_end, revision, source from app.imports where project_id = $1 and source in ('gsc_csv', 'gsc_api') and state = 'published' and id <> $2 order by current_end desc limit 20",
      [project, source.id],
    );
    return { source, ...evidence, reviewId: review?.id ?? null, versions, publications, outcomes, snapshots, followUps };
  });

export const recordPublication = async (t: Tenant, project: string, raw: unknown) => {
  const { requestKey, ...v } = z
    .object({
      requestKey: z.string(),
      reviewId: z.uuid(),
      version: z.coerce.number().int().positive(),
      publishedAt: z.iso.datetime({ offset: true, message: "Enter the date and time the edit went live." }),
      contentVersion: required(200, "Enter a version, link or change number for the published content."),
      note: z.string().trim().max(2000).default(""),
    })
    .parse(raw);
  if (Date.parse(v.publishedAt) > Date.now()) throw new AppError("invalid", "The publication time cannot be in the future.");
  return tenant(t, (db) =>
    once(db, t, requestKey, "publication.record", { project, ...v }, async () => {
      const { id } = await one<{ id: string }>(
        db,
        `insert into app.publications (organization_id, project_id, site_id, review_id, review_version, published_at, content_version, note, recorded_by)
       select organization_id, project_id, site_id, id, $2, $3, $4, $5, $6 from app.reviews where id = $1 and project_id = $7 returning id`,
        [v.reviewId, v.version, v.publishedAt, v.contentVersion, v.note, t.user.id, project],
      );
      await audit(db, "publication.record", id, project);
      return { id };
    }),
  );
};

export const recordOutcome = async (t: Tenant, project: string, raw: unknown) => {
  const { requestKey, ...v } = z
    .object({
      requestKey: z.string(),
      publicationId: z.uuid(),
      followUpImportId: z
        .uuid()
        .or(z.literal(""))
        .transform((x) => x || null),
      result: z.enum(["improved", "declined", "no_clear_change", "insufficient_evidence"]),
      limitations: required(5000, "Write what limits this conclusion."),
    })
    .parse(raw);
  if (v.result !== "insufficient_evidence" && !v.followUpImportId)
    throw new AppError("invalid", "Choose the follow-up import that supports this result, or select “Insufficient evidence”.");
  return tenant(t, (db) =>
    once(db, t, requestKey, "outcome.record", { project, ...v }, async () => {
      if (v.followUpImportId) await findImport(db, project, v.followUpImportId);
      const { id } = await one<{ id: string }>(
        db,
        `insert into app.outcomes (organization_id, project_id, site_id, publication_id, follow_up_import_id, result, limitations, recorded_by)
       select organization_id, project_id, site_id, id, $2, $3, $4, $5 from app.publications where id = $1 and project_id = $6 returning id`,
        [v.publicationId, v.followUpImportId, v.result, v.limitations, t.user.id, project],
      );
      if (v.result !== "insufficient_evidence") {
        const { page } = await one<{ page: string }>(
          db,
          "select r.page from app.reviews r join app.publications p on p.review_id = r.id where p.id = $1",
          [v.publicationId],
        );
        const measured = await measure(db, v.followUpImportId, page);
        if (!measured?.previous || !measured.current)
          throw new AppError("invalid", "The follow-up import has no rows for this page in both windows. Select “Insufficient evidence”.");
      }
      await audit(db, "outcome.record", id, project, { result: v.result });
      return { id };
    }),
  );
};

export type ReviewListRow = {
  page: string;
  import_id: string;
  decision: string;
  version: number;
  created_at: Date;
  follow_up_on: string | null;
  published_at: Date | null;
  result: string | null;
};
export const listReviews = (t: Tenant, project: string) =>
  tenant(t, (db) =>
    many<ReviewListRow>(
      db,
      `select r.page, r.import_id, v.decision, v.version, v.created_at, v.follow_up_on, p.published_at, o.result
   from app.reviews r join lateral (select * from app.review_versions where review_id = r.id order by version desc limit 1) v on true
   left join lateral (select id, published_at from app.publications where review_id = r.id order by published_at desc limit 1) p on true
   left join lateral (select result from app.outcomes where publication_id = p.id order by id desc limit 1) o on true
   where r.project_id = $1 order by v.created_at desc limit 100`,
      [project],
    ),
  );
