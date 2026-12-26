import "server-only";
import { z } from "zod";
import { type Facts, RULE_VERSION, type RuleName, recommend } from "@/shared/recommend";
import { audit, type Db, many, one, type Tenant, tenant } from "../db";
import { env } from "../env";
import { AppError } from "../errors";
import { findImport, type PageRow, pageRow } from "./imports";

export type Recommendation = {
  id: string;
  import_id: string;
  page: string;
  rule: RuleName;
  rule_version: string;
  facts: Facts;
  sources_missing: string[];
  explanation: string | null;
  explanation_source: "template" | "model";
  decision: string | null;
  decision_reason: string | null;
  wording: string | null;
};
export const SUGGESTION_LIMIT = 25;

export const refreshRecommendations = (t: Tenant, project: string, importId: string) =>
  tenant(t, async (db) => {
    const source = await findImport(db, project, importId);
    if (source?.state !== "published") throw new AppError("conflict", "Only the current import revision can produce recommendations.");
    const rows = (
      await many<Parameters<typeof pageRow>[0]>(
        db,
        `select * from app.review_pages($1) where not finished and (loss > 0 or loss is null) order by loss is null, loss desc, page limit ${SUGGESTION_LIMIT}`,
        [importId],
      )
    ).map(pageRow);
    const gaps = new Map(
      (
        await many<{ page: string; missing: number; reviewed: number }>(
          db,
          `select q.page, count(*) filter (where a.status = 'missing') missing, count(a.status) reviewed from app.questions q
     left join lateral (select status from app.answers where question_id = q.id order by id desc limit 1) a on true where q.project_id = $1 group by q.page`,
          [project],
        )
      ).map((g) => [g.page, g]),
    );
    const has = async (sql: string) => Boolean((await db.query(sql, [project])).rowCount);
    const analytics = await has("select 1 from app.imports where project_id = $1 and source = 'ga4_api' and state = 'published' limit 1");
    const observed = await has("select 1 from app.observations where project_id = $1 and eligible limit 1");
    const { site_id: site } = await one<{ site_id: string }>(db, "select site_id from app.imports where id = $1", [importId]);
    await db.query("select pg_advisory_xact_lock(hashtextextended($1, 2))", [importId]);
    const wanted: { page: string; rule: RuleName; facts: Facts; missing: string[] }[] = [];
    for (const row of rows) {
      const gap = gaps.get(row.page);
      const result = recommend({ ...row, missingAnswers: gap?.reviewed ? gap.missing : null });
      if (!result) continue;
      const missing = [
        !row.aiPrevious || !row.aiCurrent ? "Google AI rows" : "",
        gap?.reviewed ? "" : "reviewed questions",
        analytics ? "" : "Google Analytics",
        observed ? "" : "AI answer observations",
      ].filter(Boolean);
      wanted.push({ page: row.page, ...result, missing });
    }
    const list = JSON.stringify(wanted);
    // What the facts no longer support is retired. What is unchanged keeps its decision.
    await db.query(
      `update app.recommendations r set retired_at = now() where import_id = $1 and retired_at is null and not exists (
         select from jsonb_to_recordset($2::jsonb) as w(page text, rule text, facts jsonb)
         where w.page = r.page and w.rule = r.rule and w.facts = r.facts and r.rule_version = $3)`,
      [importId, list, RULE_VERSION],
    );
    const { rowCount } = await db.query(
      `insert into app.recommendations (organization_id, project_id, site_id, import_id, page, rule, rule_version, facts, sources_missing)
       select $1, $2, $3, $4, w.page, w.rule, $5, w.facts, array(select jsonb_array_elements_text(w.missing))
       from jsonb_to_recordset($6::jsonb) as w(page text, rule text, facts jsonb, missing jsonb)
       on conflict (import_id, page) where retired_at is null do nothing`,
      [t.org, project, site, importId, RULE_VERSION, list],
    );
    const added = rowCount ?? 0;
    await audit(db, "recommendations.refresh", importId, project, { added });
    return added;
  });

export const recommendationsFor = (db: Db, importId: string) =>
  many<Recommendation>(
    db,
    `select r.id, r.import_id, r.page, r.rule, r.rule_version, r.facts, r.sources_missing, r.explanation, r.explanation_source, d.decision, d.reason decision_reason,
     (select j.status || coalesce(': ' || j.error_message, '') from app.jobs j where j.kind = 'explain' and j.dedupe_key = r.id::text order by j.id desc limit 1) wording
   from app.recommendations r left join lateral (select * from app.recommendation_decisions where recommendation_id = r.id order by id desc limit 1) d on true
   where r.import_id = $1 and r.retired_at is null order by (r.facts->>'clicksLost')::bigint desc nulls last, r.page`,
    [importId],
  );

export const listRecommendations = (t: Tenant, importId: string) => tenant(t, (db) => recommendationsFor(db, importId));

export const decideRecommendation = async (t: Tenant, project: string, raw: unknown) => {
  const v = z
    .object({ id: z.uuid(), decision: z.enum(["accepted", "dismissed"]), reason: z.string().trim().min(1, "Write the reason.").max(2000) })
    .parse(raw);
  return tenant(t, async (db) => {
    await one(
      db,
      `insert into app.recommendation_decisions (organization_id, project_id, site_id, recommendation_id, decision, reason, decided_by)
      select organization_id, project_id, site_id, id, $2, $3, $4 from app.recommendations where id = $1 and project_id = $5 returning id`,
      [v.id, v.decision, v.reason, t.user.id, project],
    );
    await audit(db, `recommendation.${v.decision}`, v.id, project);
  });
};

export const requestWording = (t: Tenant, project: string, id: string) =>
  tenant(t, async (db) => {
    await one(db, "select id from app.recommendations where id = $1 and project_id = $2", [id, project]);
    await db.query("select app.request_explanation($1, $2)", [id, env().INTEGRATION_MODE === "live" ? "live" : "fixture"]);
  });

export type { PageRow };
