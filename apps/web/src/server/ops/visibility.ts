import "server-only";
import { z } from "zod";
import { audit, many, one, type Tenant, tenant } from "../db";
import { env } from "../env";
import { once } from "../request-key";

export type Mode = {
  provider: string;
  mode: string;
  title: string;
  state: "pending" | "approved" | "disabled";
  reason: string;
  terms_url: string;
  max_cost_micros: number | null;
};
export type Brand = { id: string; name: string; aliases: string[]; not_this: string[]; domains: string[]; is_own: boolean };
export type Prompt = { id: string; text: string; kind: "neutral" | "branded" };
export type Run = {
  id: string;
  transport: "fixture" | "live";
  fixture_set: string | null;
  locale: string;
  brand_ids: string[];
  prompt_ids: string[];
  created_at: Date;
  scheduled: number;
  done: number;
  eligible: number;
};
export type Metric = {
  provider: string;
  mode: string;
  kind: Prompt["kind"];
  brand_id: string;
  scheduled: number;
  eligible: number;
  excluded: number;
  failed: number;
  uncertain: number;
  pending: number;
  mentions: number;
  recommendations: number;
  recommendation_known: number;
  citations: number;
  citation_known: number;
};
export type Observation = {
  id: string;
  provider: string;
  mode: string;
  prompt_id: string;
  prompt: string;
  prompt_kind: Prompt["kind"];
  requested_model: string;
  actual_model: string | null;
  status: string;
  search_status: string | null;
  eligible: boolean;
  exclusion: string | null;
  answer: string | null;
  cost_micros: number | null;
  observed_at: Date | null;
  extraction_version: string | null;
  sources: { url: string; title: string | null; domain: string; kind: "retrieved" | "cited" }[];
  brands: { brand_id: string; mentioned: boolean; recommended: boolean | null; cited: boolean | null; passage: string | null }[];
};

/** Models are fixed here so that two runs stay comparable. The provider's actual model is recorded too. */
export const models: Record<string, string> = {
  "openai/responses_web_search": "gpt-6.3-astra",
  "anthropic/messages_web_search": "claude-opus-5-6",
  "google/gemini_direct": "gemini-3.8-flash",
  "perplexity/agent_api": "perplexity/sonar",
};
export const fixtureSets = ["baseline", "outage", "search-failed", "unclear", "malformed", "limited"] as const;

const lines = z
  .string()
  .max(4000)
  .default("")
  .transform((v) => [
    ...new Set(
      v
        .split(/[\n,]/)
        .map((l) => l.trim())
        .filter(Boolean),
    ),
  ])
  .pipe(z.array(z.string().max(200)).max(20, "Use at most 20 entries."));
const domain = z
  .string()
  .toLowerCase()
  .transform((v) =>
    v
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .replace(/\/$/, ""),
  )
  .pipe(z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, "Enter domains such as example.com."));

export const visibility = (t: Tenant, project: string) =>
  tenant(t, async (db) => ({
    modes: await many<Mode>(
      db,
      "select provider, mode, title, state, reason, terms_url, max_cost_micros from app.provider_modes where mode <> 'explanation' order by title",
    ),
    brands: await many<Brand>(
      db,
      "select id, name, aliases, not_this, domains, is_own from app.brands where project_id = $1 and retired_at is null order by is_own desc, name",
      [project],
    ),
    prompts: await many<Prompt>(db, "select id, text, kind from app.prompts where project_id = $1 and retired_at is null order by id", [
      project,
    ]),
    runs: await many<Run>(
      db,
      `select r.id, r.transport, r.fixture_set, r.locale, r.brand_ids, r.prompt_ids, r.created_at, count(o.id) scheduled,
      count(o.id) filter (where o.status <> 'scheduled') done, count(o.id) filter (where o.eligible) eligible
    from app.runs r join app.observations o on o.run_id = r.id where r.project_id = $1 group by r.id, r.transport, r.fixture_set, r.locale, r.brand_ids, r.prompt_ids, r.created_at order by r.id desc limit 30`,
      [project],
    ),
  }));

export const addBrand = async (t: Tenant, project: string, raw: unknown) => {
  const v = z
    .object({
      name: z.string().trim().min(1, "Enter the brand name.").max(200),
      aliases: lines,
      notThis: lines,
      domains: lines.pipe(z.array(domain)),
      isOwn: z.boolean(),
    })
    .parse(raw);
  return tenant(
    t,
    async (db) =>
      (
        await one<{ id: string }>(
          db,
          "insert into app.brands (organization_id, project_id, name, aliases, not_this, domains, is_own) values ($1, $2, $3, $4, $5, $6, $7) returning id",
          [t.org, project, v.name, v.aliases, v.notThis, v.domains, v.isOwn],
        )
      ).id,
  );
};
export const addPrompt = async (t: Tenant, project: string, raw: unknown) => {
  const v = z.object({ text: z.string().trim().min(3, "Enter the prompt.").max(2000), kind: z.enum(["neutral", "branded"]) }).parse(raw);
  return tenant(
    t,
    async (db) =>
      (
        await one<{ id: string }>(
          db,
          "insert into app.prompts (organization_id, project_id, text, kind) values ($1, $2, $3, $4) returning id",
          [t.org, project, v.text, v.kind],
        )
      ).id,
  );
};
/** Brands and prompts are never edited in place, because old runs must keep their meaning. */
export const retire = (t: Tenant, project: string, table: "brands" | "prompts", id: string) =>
  tenant(t, async (db) => {
    await one(
      db,
      `update app.${table === "brands" ? "brands" : "prompts"} set retired_at = now() where project_id = $1 and id = $2 and retired_at is null returning id`,
      [project, id],
    );
    await audit(db, `${table}.retire`, id, project);
  });

export const scheduleRun = async (t: Tenant, project: string, raw: unknown) => {
  const { requestKey, ...v } = z
    .object({
      requestKey: z.string(),
      locale: z.string().regex(/^[a-z]{2}-[A-Z]{2}$/, "Use a locale such as en-IN."),
      fixtureSet: z.enum(fixtureSets).default("baseline"),
      prompts: z.array(z.uuid()).min(1, "Choose at least one prompt.").max(50),
      brands: z.array(z.uuid()).min(1, "Add at least one brand.").max(20),
      modes: z.array(z.string().refine((m) => m in models, "This provider mode is not available.")).min(1, "Choose at least one provider."),
    })
    .parse(raw);
  const live = env().INTEGRATION_MODE === "live";
  const targets = v.modes.map((m) => ({ provider: m.split("/")[0], mode: m.split("/")[1], model: models[m] }));
  return tenant(t, (db) =>
    once(db, t, requestKey, "run.schedule", { project, ...v }, async () =>
      one<{ id: string }>(db, "select app.schedule_run($1, $2, $3, $4, $5, $6, $7) id", [
        project,
        live ? "live" : "fixture",
        live ? null : v.fixtureSet,
        v.locale,
        v.prompts,
        v.brands,
        JSON.stringify(targets),
      ]),
    ),
  );
};

export const getRun = (t: Tenant, project: string, id: string) =>
  tenant(t, async (db) => {
    const run = await one<Run>(
      db,
      `select r.*, count(o.id) scheduled, count(o.id) filter (where o.status <> 'scheduled') done, count(o.id) filter (where o.eligible) eligible
    from app.runs r join app.observations o on o.run_id = r.id where r.project_id = $1 and r.id = $2 group by r.organization_id, r.project_id, r.id`,
      [project, id],
    );
    return {
      run,
      brands: await many<Brand>(
        db,
        "select id, name, aliases, not_this, domains, is_own from app.brands where id = any($1) order by is_own desc, name",
        [run.brand_ids],
      ),
      metrics: await many<Metric>(db, "select * from app.run_metrics($1) order by provider, mode, kind desc, brand_id", [id]),
      observations: await many<Observation>(
        db,
        `select o.id, o.provider, o.mode, o.prompt_id, p.text prompt, p.kind prompt_kind, o.requested_model, o.actual_model, o.status, o.search_status, o.eligible, o.exclusion, o.answer,
        o.cost_micros, o.observed_at, o.extraction_version,
        coalesce((select jsonb_agg(jsonb_build_object('url', s.url, 'title', s.title, 'domain', s.domain, 'kind', s.kind) order by s.position) from app.observation_sources s where s.observation_id = o.id), '[]') sources,
        coalesce((select jsonb_agg(jsonb_build_object('brand_id', b.brand_id, 'mentioned', b.mentioned, 'recommended', b.recommended, 'cited', b.cited, 'passage', b.passage)) from app.observation_brands b where b.observation_id = o.id), '[]') brands
      from app.observations o join app.prompts p on p.id = o.prompt_id where o.run_id = $1 order by p.id, o.provider`,
        [id],
      ),
    };
  });
export type RunDetail = Awaited<ReturnType<typeof getRun>>;

export type Rate = { hits: number; of: number };
export type Trend = { key: string; provider: string; mode: string; brand: string; before: Rate; after: Rate; withheld: string | null };

/**
 * Compares brand mentions in two runs. A provider is comparable only when the same prompts were eligible in both,
 * with the same models and brand rules. Only neutral prompts count, because a prompt that names a brand gets it back.
 * The pooled line needs every provider, so an outage can never look like a gain.
 */
export function compareRuns(before: RunDetail, after: RunDetail): { cohortProblem: string | null; trends: Trend[]; pooled: Trend[] } {
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const [x, y] = [before.run, after.run];
  const cohortProblem = !same(x.prompt_ids, y.prompt_ids)
    ? "The runs use different prompts."
    : !same(x.brand_ids, y.brand_ids)
      ? "The runs track different brands."
      : x.locale !== y.locale
        ? "The runs use different locales."
        : x.transport !== y.transport
          ? "One run is synthetic and the other is live."
          : !after.observations.some((o) => o.prompt_kind === "neutral")
            ? "Every prompt names a brand, so mentions say nothing about visibility."
            : null;
  if (cohortProblem) return { cohortProblem, trends: [], pooled: [] };

  const neutral = (detail: RunDetail) => detail.observations.filter((o) => o.prompt_kind === "neutral");
  const pairs = [...new Set([...neutral(before), ...neutral(after)].map((o) => `${o.provider}/${o.mode}`))].sort();
  const of = (detail: RunDetail, pair: string) => neutral(detail).filter((o) => `${o.provider}/${o.mode}` === pair);
  const rate = (observations: Observation[], brand: string): Rate => {
    const eligible = observations.filter((o) => o.eligible);
    return { hits: eligible.filter((o) => o.brands.some((b) => b.brand_id === brand && b.mentioned)).length, of: eligible.length };
  };
  const problem = (pair: string): string | null => {
    const [a, b] = [of(before, pair), of(after, pair)];
    if (!a.length || !b.length) return "This provider is missing from one run.";
    const prompts = (list: Observation[]) => list.filter((o) => o.eligible).map((o) => o.prompt_id);
    if (!prompts(a).length || !same(prompts(a), prompts(b))) return "Different prompts gave usable answers.";
    const used = (list: Observation[]) => [...new Set(list.flatMap((o) => (o.eligible ? [`${o.requested_model} ${o.actual_model}`] : [])))];
    if (!same(used(a), used(b))) return "The provider answered with a different model.";
    const rules = (list: Observation[]) => [...new Set(list.flatMap((o) => (o.eligible ? [o.extraction_version ?? ""] : [])))];
    return same(rules(a), rules(b)) ? null : "The rules that find brands changed between the runs.";
  };
  const problems = new Map(pairs.map((p) => [p, problem(p)]));
  const trends = after.brands.flatMap((brand) =>
    pairs.map((pair) => ({
      key: `${brand.id}:${pair}`,
      provider: pair.split("/")[0] ?? "",
      mode: pair.split("/")[1] ?? "",
      brand: brand.name,
      before: rate(of(before, pair), brand.id),
      after: rate(of(after, pair), brand.id),
      withheld: problems.get(pair) ?? null,
    })),
  );
  const anyProblem = [...problems.values()].some(Boolean);
  const pooled = after.brands.map((brand) => ({
    key: `${brand.id}:all`,
    provider: "all",
    mode: "",
    brand: brand.name,
    before: rate(neutral(before), brand.id),
    after: rate(neutral(after), brand.id),
    withheld: anyProblem ? "At least one provider cannot be compared, so a combined trend would mislead." : null,
  }));
  return { cohortProblem: null, trends, pooled };
}

/** Share of voice: a brand's mentions divided by all tracked brands' mentions, over eligible answers to neutral prompts. Null when nothing was mentioned. */
export function shareOfVoice(metrics: Metric[], brand: string): Rate & { share: number | null } {
  const sum = (list: Metric[]) => list.reduce((total, m) => total + m.mentions, 0);
  const neutral = metrics.filter((m) => m.kind === "neutral");
  const [hits, of] = [sum(neutral.filter((m) => m.brand_id === brand)), sum(neutral)];
  return { hits, of, share: of ? hits / of : null };
}
