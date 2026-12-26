import Link from "next/link";
import { env } from "@/server/env";
import { fixtureSets, models, visibility } from "@/server/ops/visibility";
import { usage } from "@/server/ops/workspace";
import { projectPage } from "@/server/page";
import { Field, Tag, When, words } from "@/ui/bits";
import { Form, Refresh } from "@/ui/form";
import { RunCost } from "@/ui/run-cost";
import { addBrand, addPrompt, retire, scheduleRun } from "../../../../../actions";
export const metadata = { title: "AI visibility" };

export default async function Page({ params }: { params: Promise<{ org: string; project: string }> }) {
  const { t, project, base, canEdit, organization } = await projectPage(params);
  const [{ modes, brands, prompts, runs }, { meters }] = await Promise.all([visibility(t, project.id), usage(t)]);
  const live = env().INTEGRATION_MODE === "live";
  const bind = [organization.id, project.id] as const;
  const left = (name: string) => {
    const meter = meters.find((m) => m.meter === name);
    return meter ? Math.max(0, meter.allowed - meter.used) : 0;
  };
  const usable = modes.filter((m) => `${m.provider}/${m.mode}` in models && (live ? m.state === "approved" : m.state !== "disabled"));
  return (
    <main id="content">
      <div className="head">
        <div>
          <h1>AI visibility</h1>
          <p className="lead">Ask AI providers the same prompts over time and count which brands their answers name and cite.</p>
        </div>
      </div>
      <Refresh active={runs.some((r) => r.done < r.scheduled)} />
      <p className="facts">
        Answers come from provider APIs. They can differ from what people see in the ChatGPT, Claude, Gemini or Perplexity apps.
      </p>
      <section>
        <h2>Runs</h2>
        {runs.length ? (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Started</th>
                  <th>Data</th>
                  <th>Locale</th>
                  <th>Usable answers</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`${base}/visibility/${r.id}`}>
                        <When at={r.created_at} />
                      </Link>
                    </td>
                    <td>{r.transport === "fixture" ? <Tag tone="note">Synthetic, {r.fixture_set}</Tag> : "Live"}</td>
                    <td>{r.locale}</td>
                    <td>
                      {r.eligible} of {r.scheduled}
                      {r.done < r.scheduled && `, ${r.scheduled - r.done} waiting`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>No runs yet. Add a brand and a prompt, then start one.</p>
        )}
        {canEdit &&
          brands.length > 0 &&
          prompts.length > 0 &&
          (usable.length ? (
            <details open={!runs.length}>
              <summary>Start a run</summary>
              <Form action={scheduleRun.bind(null, ...bind)} submit="Start run">
                <fieldset>
                  <legend>Prompts</legend>
                  {prompts.map((p) => (
                    <label key={p.id}>
                      <input type="checkbox" name="prompts" value={p.id} defaultChecked />
                      {p.text}
                    </label>
                  ))}
                </fieldset>
                <fieldset>
                  <legend>Brands</legend>
                  {brands.map((b) => (
                    <label key={b.id}>
                      <input type="checkbox" name="brands" value={b.id} defaultChecked />
                      {b.name}
                    </label>
                  ))}
                </fieldset>
                <fieldset>
                  <legend>Providers</legend>
                  {usable.map((m) => (
                    <label key={m.mode}>
                      <input type="checkbox" name="modes" value={`${m.provider}/${m.mode}`} defaultChecked />
                      {m.title}
                    </label>
                  ))}
                </fieldset>
                <Field
                  label="Language and country"
                  hint="Providers get the country only, and Gemini gets neither. Write the prompt in the language you want."
                >
                  <input name="locale" defaultValue="en-IN" pattern="[a-z]{2}-[A-Z]{2}" required />
                </Field>
                {!live && (
                  <Field label="Synthetic answers to use" hint="This server is in test mode. No provider is contacted.">
                    <select name="fixtureSet">
                      {fixtureSets.map((s) => (
                        <option key={s} value={s}>
                          {words(s.replace("-", " "))}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                <RunCost
                  prompts={prompts.length}
                  modes={usable.map((m) => ({ value: `${m.provider}/${m.mode}`, micros: live ? (m.max_cost_micros ?? 0) : 0 }))}
                  observationsLeft={left("observations")}
                  microsLeft={left("provider_cost_micros")}
                  live={live}
                />
              </Form>
            </details>
          ) : (
            <p className="notice">No provider is approved for live calls yet.</p>
          ))}
      </section>
      <div className="cols">
        <section>
          <h2>Brands</h2>
          {brands.map((b) => (
            <div className="item" key={b.id}>
              <div className="row">
                <h3>{b.name}</h3>
                <Tag>{b.is_own ? "Yours" : "Competitor"}</Tag>
              </div>
              <p className="facts">
                {[
                  b.aliases.length && `Also: ${b.aliases.join(", ")}`,
                  b.not_this.length && `Not: ${b.not_this.join(", ")}`,
                  b.domains.length && `Sites: ${b.domains.join(", ")}`,
                ]
                  .filter(Boolean)
                  .join(". ") || "No other names or sites."}
              </p>
              {canEdit && <Form action={retire.bind(null, ...bind, "brands", b.id)} submit="Stop tracking" quiet />}
            </div>
          ))}
          {canEdit && (
            <details open={!brands.length}>
              <summary>Add a brand</summary>
              <Form action={addBrand.bind(null, ...bind)} submit="Add brand">
                <Field label="Brand name">
                  <input name="name" required maxLength={200} />
                </Field>
                <Field label="Whose brand is it?">
                  <select name="owner">
                    <option value="own">Yours</option>
                    <option value="competitor">A competitor</option>
                  </select>
                </Field>
                <Field label="Other names" hint="Separate with commas.">
                  <input name="aliases" />
                </Field>
                <Field label="Similar names to ignore" hint="For example another company with the same word.">
                  <input name="notThis" />
                </Field>
                <Field label="Its websites" hint="For example example.com. Citations are matched to these.">
                  <input name="domains" />
                </Field>
              </Form>
            </details>
          )}
        </section>
        <section>
          <h2>Prompts</h2>
          {prompts.map((p) => (
            <div className="item" key={p.id}>
              <p>{p.text}</p>
              <div className="row">
                <Tag>{p.kind === "branded" ? "Names a brand" : "Neutral"}</Tag>
                {canEdit && <Form action={retire.bind(null, ...bind, "prompts", p.id)} submit="Stop using" quiet />}
              </div>
            </div>
          ))}
          {canEdit && (
            <details open={!prompts.length}>
              <summary>Add a prompt</summary>
              <Form action={addPrompt.bind(null, ...bind)} submit="Add prompt">
                <Field label="Prompt">
                  <textarea name="text" required maxLength={2000} />
                </Field>
                <Field label="Type" hint="A prompt that names a brand makes a mention more likely.">
                  <select name="kind">
                    <option value="neutral">Neutral</option>
                    <option value="branded">Names a brand</option>
                  </select>
                </Field>
              </Form>
            </details>
          )}
        </section>
      </div>
      <section>
        <h2>Provider permissions</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Provider</th>
                <th>Live use</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {modes.map((m) => (
                <tr key={m.mode}>
                  <th scope="row">{m.title}</th>
                  <td>
                    {m.state === "approved" ? (
                      <Tag tone="good">Approved</Tag>
                    ) : m.state === "disabled" ? (
                      <Tag tone="bad">Disabled</Tag>
                    ) : (
                      <Tag>Not approved</Tag>
                    )}
                  </td>
                  <td>
                    {m.reason}{" "}
                    <a href={m.terms_url} rel="noreferrer noopener" target="_blank">
                      Provider terms
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
