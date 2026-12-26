import Link from "next/link";
import { compareRuns, getRun, type Metric, type Rate, shareOfVoice, type Trend, visibility } from "@/server/ops/visibility";
import { found, projectPage } from "@/server/page";
import { percent, Tag, When, words } from "@/ui/bits";
import { Refresh } from "@/ui/form";
export const metadata = { title: "AI visibility run" };
const names: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Claude",
  google: "Gemini",
  perplexity: "Perplexity",
  all: "All providers",
};
/** A combined rate from different providers would mislead even without an arrow beside it. */
const pooledHidden = (x: Trend) => x.provider === "all" && x.withheld !== null;
const rate = (r: Rate) => (r.of ? `${r.hits} of ${r.of} (${percent(r.hits, r.of, 0)})` : "Not available");

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ org: string; project: string; run: string }>;
  searchParams: Promise<{ with?: string }>;
}) {
  const { t, project, base } = await projectPage(params);
  const [{ run: id }, { with: other }] = [await params, await searchParams];
  const detail = await found(getRun(t, project.id, id));
  const { run, brands, metrics, observations } = detail;
  const earlier = (await visibility(t, project.id)).runs.filter((r) => r.created_at < run.created_at);
  const before = (earlier.find((r) => r.id === other) ?? earlier[0])?.id;
  const compared = before ? compareRuns(await found(getRun(t, project.id, before)), detail) : null;
  // One brand's rows are enough here, because each brand is checked in the same answers.
  const providers = [...new Set(metrics.map((m) => m.provider))].map((provider) => {
    const rows = metrics.filter((m) => m.provider === provider && m.brand_id === brands[0]?.id);
    const sum = (pick: (m: Metric) => number) => rows.reduce((total, m) => total + pick(m), 0);
    return {
      provider,
      counts: [
        sum((m) => m.scheduled),
        sum((m) => m.eligible),
        sum((m) => m.excluded),
        sum((m) => m.failed),
        sum((m) => m.uncertain),
        sum((m) => m.pending),
      ],
    };
  });
  const kinds = (["neutral", "branded"] as const).filter((k) => metrics.some((m) => m.kind === k));
  return (
    <main id="content">
      <div className="head">
        <div>
          <p>
            <Link href={`${base}/visibility`}>AI visibility</Link>
          </p>
          <h1>
            {run.eligible} of {run.scheduled} answers can be counted
          </h1>
          <p className="lead">
            Started <When at={run.created_at} />, {run.locale}
          </p>
        </div>
        {run.transport === "fixture" && <Tag tone="note">Synthetic data</Tag>}
      </div>
      <Refresh active={run.done < run.scheduled} />
      <section>
        <h2>Coverage</h2>
        <p className="facts">Only usable answers count below. A failed or missing answer is never read as “not mentioned”.</p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Provider</th>
                <th className="n">Asked</th>
                <th className="n">Usable</th>
                <th className="n">Left out</th>
                <th className="n">Failed</th>
                <th className="n">Charge unclear</th>
                <th className="n">Waiting</th>
              </tr>
            </thead>
            <tbody>
              {providers.map((m) => (
                <tr key={m.provider}>
                  <th scope="row">{names[m.provider]}</th>
                  {m.counts.map((n, i) => (
                    <td className="n" key={["s", "e", "x", "f", "u", "p"][i]}>
                      {n}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section>
        <h2>Brands in the answers</h2>
        <div className="scroll">
          <table>
            <caption>Each brand counts at most once per usable answer. “Cited” means the answer linked to the brand’s site.</caption>
            <thead>
              <tr>
                <th>Brand</th>
                <th>Provider</th>
                <th>Prompts</th>
                <th className="n">Mentioned</th>
                <th className="n">Recommended</th>
                <th className="n">Cited</th>
              </tr>
            </thead>
            <tbody>
              {brands.flatMap((b) =>
                metrics
                  .filter((m) => m.brand_id === b.id)
                  .map((m) => (
                    <tr key={b.id + m.mode + m.kind}>
                      <th scope="row">{b.name}</th>
                      <td>{names[m.provider]}</td>
                      <td>{m.kind === "branded" ? "Name a brand" : "Neutral"}</td>
                      <td className="n">{rate({ hits: m.mentions, of: m.eligible })}</td>
                      <td className="n">
                        {m.recommendation_known ? `${m.recommendations} of ${m.recommendation_known} clear` : "Unknown"}
                      </td>
                      <td className="n">{m.mode === "gemini_direct" ? "No sources" : rate({ hits: m.citations, of: m.citation_known })}</td>
                    </tr>
                  )),
              )}
            </tbody>
          </table>
        </div>
        {kinds.includes("branded") && (
          <p className="facts">
            A prompt that names a brand usually gets it back in the answer. Those prompts are listed apart, and they are left out of the
            share and the change below.
          </p>
        )}
        <p>
          Share of all tracked brand mentions, neutral prompts only:{" "}
          {brands
            .map((b) => {
              const s = shareOfVoice(metrics, b.id);
              return `${b.name} ${s.share === null ? "not available" : `${s.hits} of ${s.of}`}`;
            })
            .join(", ")}
          .
        </p>
      </section>
      <section>
        <h2>Change since an earlier run</h2>
        {!compared ? (
          <p>This is the first run. Repeat it with the same prompts and brands to see a change.</p>
        ) : (
          <>
            {earlier.length > 1 && (
              <p>
                Compare with:{" "}
                {earlier.slice(0, 6).map((r, i) => (
                  <span key={r.id}>
                    {i > 0 && ", "}
                    {r.id === before ? (
                      <strong>
                        <When at={r.created_at} />
                      </strong>
                    ) : (
                      <Link href={`?with=${r.id}`}>
                        <When at={r.created_at} />
                      </Link>
                    )}
                  </span>
                ))}
              </p>
            )}
            {compared.cohortProblem ? (
              <p className="notice">No change is shown. {compared.cohortProblem}</p>
            ) : (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Brand</th>
                      <th>Provider</th>
                      <th className="n">Mentioned before</th>
                      <th className="n">Mentioned now</th>
                      <th>Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...compared.trends, ...compared.pooled].map((x) => (
                      <tr key={x.key}>
                        <th scope="row">{x.brand}</th>
                        <td>{names[x.provider]}</td>
                        <td className="n">{pooledHidden(x) ? "Not shown" : rate(x.before)}</td>
                        <td className="n">{pooledHidden(x) ? "Not shown" : rate(x.after)}</td>
                        <td>
                          {x.withheld ? (
                            <>
                              <Tag tone="note">Not shown</Tag> {x.withheld}
                            </>
                          ) : x.after.hits === x.before.hits ? (
                            "Same"
                          ) : (
                            `${x.after.hits > x.before.hits ? "+" : ""}${x.after.hits - x.before.hits} answers`
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>
      <section>
        <h2>Every answer</h2>
        {observations.map((o) => (
          <article className="item" key={o.id}>
            <div className="row">
              <h3>{names[o.provider]}</h3>
              {o.eligible ? (
                <Tag tone="good">Counted</Tag>
              ) : (
                <Tag tone={o.status === "scheduled" ? "note" : "bad"}>
                  {o.status === "scheduled" ? "Waiting" : o.status === "succeeded" ? "Left out" : words(o.status)}
                </Tag>
              )}
              <span className="facts">{o.actual_model ?? o.requested_model}</span>
            </div>
            <p>
              {o.prompt} {o.prompt_kind === "branded" && <Tag>Names a brand</Tag>}
            </p>
            {o.exclusion && <p className="bad">{words(o.exclusion)}</p>}
            {o.answer && <pre className="copy">{o.answer}</pre>}
            {o.sources.length > 0 && (
              <ul>
                {o.sources
                  .filter((s) => s.kind === "cited" || !o.sources.some((c) => c.kind === "cited" && c.url === s.url))
                  .map((s) => (
                    <li key={s.kind + s.url}>
                      <a href={s.url} rel="noreferrer noopener nofollow" target="_blank">
                        {s.title ?? s.domain}
                      </a>
                      , {s.domain}, {s.kind === "cited" ? "cited in the answer" : "found in the search"}
                    </li>
                  ))}
              </ul>
            )}
            {o.extraction_version && (
              <p className="facts">
                Brand rules: {o.extraction_version}. Search:{" "}
                {o.search_status ? words(o.search_status).toLowerCase() : "not used by this mode"}.
                {o.cost_micros !== null && ` Cost: $${(o.cost_micros / 1e6).toFixed(4)}.`}
              </p>
            )}
          </article>
        ))}
      </section>
    </main>
  );
}
