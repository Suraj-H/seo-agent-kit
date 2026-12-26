import Link from "next/link";
import { notFound } from "next/navigation";
import type { PageRow } from "@/server/ops/imports";
import { getPageReview, type Measurement } from "@/server/ops/reviews";
import { found, projectPage } from "@/server/page";
import { day, Field, number, pathOf, percent, range, Tag, When, words } from "@/ui/bits";
import { Form } from "@/ui/form";
import { Source } from "@/ui/source";
import { recordOutcome, recordPublication, saveReview } from "../../../../../actions";
export const metadata = { title: "Page review" };

const Counts = ({ name, a, b }: { name: string; a: PageRow["previous"]; b: PageRow["previous"] }) => (
  <tr>
    <th scope="row">{name}</th>
    {[a, b].map((s, i) =>
      s ? (
        <td key={i ? "now" : "before"}>
          {number(s.clicks)} clicks, {number(s.impressions)} impressions
          <br />
          <span className="facts">
            CTR {percent(s.clicks, s.impressions)}, source row {s.row}
          </span>
        </td>
      ) : (
        <td key={i ? "now" : "before"}>
          Unknown
          <br />
          <span className="facts">No row in the source</span>
        </td>
      ),
    )}
    <td>
      {a && b ? `${b.clicks - a.clicks > 0 ? "+" : ""}${number(b.clicks - a.clicks)} clicks` : "Not calculated"}
      {a?.impressions && b?.impressions ? (
        <>
          <br />
          <span className="facts">CTR {((b.clicks / b.impressions - a.clicks / a.impressions) * 100).toFixed(1)} points</span>
        </>
      ) : null}
    </td>
  </tr>
);
/** The chosen measure for the edited page and the pages that did not change. */
const Measured = ({ m }: { m: Measurement }) => {
  const value = (s: PageRow["previous"]) =>
    !s ? "Unknown" : m.measure === "ctr" ? percent(s.clicks, s.impressions) : `${number(s.clicks)} clicks`;
  return (
    <div className="scroll">
      <table>
        <caption>{words(m.measure)}, the measure chosen at approval</caption>
        <thead>
          <tr>
            <th>Page</th>
            <th>{range(m.before.start, m.before.end)}</th>
            <th>{range(m.after.start, m.after.end)}</th>
          </tr>
        </thead>
        <tbody>
          {m.pages.map((p, i) => (
            <tr key={p.page}>
              <td className="url">
                {pathOf(p.page)}
                {i > 0 && <span className="facts"> comparison</span>}
              </td>
              <td>{value(p.before)}</td>
              <td>{value(p.after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
const results = {
  improved: "Improved",
  declined: "Declined",
  no_clear_change: "No clear change",
  insufficient_evidence: "Insufficient evidence",
} as Record<string, string>;

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ org: string; project: string }>;
  searchParams: Promise<{ import?: string; page?: string }>;
}) {
  const { t, project, base, canEdit, organization } = await projectPage(params);
  const { import: importId, page } = await searchParams;
  if (!importId || !page) notFound();
  const r = await found(getPageReview(t, project.id, importId, page));
  const latest = r.versions[0];
  const publication = r.publications[0];
  const canPublish = latest?.decision === "approve_edit" && !r.publications.some((p) => p.review_version === latest.version);
  const bind = [organization.id, project.id] as const;
  return (
    <main id="content">
      <div className="head">
        <div>
          <p>
            <Link href={`${base}?import=${r.source.id}`}>Weekly review</Link>
          </p>
          <h1 style={{ overflowWrap: "anywhere" }}>{pathOf(page)}</h1>
          <p>
            <a href={page} rel="noreferrer noopener" target="_blank">
              Open the live page
            </a>
          </p>
          {r.endsOn && (
            <p className="notice">
              This page’s end date is {day(r.endsOn)}. {r.endsOn < r.source.current_end && "After that day, fewer clicks are expected."}
            </p>
          )}
        </div>
      </div>
      <Source source={r.source} />
      <section>
        <h2>What was recorded</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Scope</th>
                <th>Before</th>
                <th>Now</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              <Counts name="Overall Google search" a={r.row.previous} b={r.row.current} />
              <Counts name="Google AI features, a part of overall" a={r.row.aiPrevious} b={r.row.aiCurrent} />
            </tbody>
          </table>
        </div>
        {r.row.loss === null && (
          <p className="notice">
            {r.row.status}. No loss is calculated until this is explained. A missing row can mean a redirect, a new page or a row that
            Google left out.
          </p>
        )}
        {r.queries.length > 0 && (
          <details open>
            <summary>Searches that led to this page</summary>
            <div className="scroll">
              <table>
                <caption>Google hides rare searches, so these rows do not add up to the page total.</caption>
                <thead>
                  <tr>
                    <th>Search</th>
                    <th className="n">Clicks before</th>
                    <th className="n">Clicks now</th>
                    <th className="n">Impressions before</th>
                    <th className="n">Impressions now</th>
                  </tr>
                </thead>
                <tbody>
                  {r.queries.map((q) => (
                    <tr key={q.query}>
                      <td className="url">{q.query}</td>
                      {[q.previous, q.current, q.previous_impressions, q.current_impressions].map((n, i) => (
                        <td className="n" key={["a", "b", "c", "d"][i]}>
                          {n === null ? "Unknown" : number(n)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
        {r.sessions && (
          <details>
            <summary>Google Analytics visits from Google organic search</summary>
            <p className="facts">
              Sessions are not clicks, and they are never assigned to single searches. Windows:{" "}
              {range(r.sessions.source.previous_start, r.sessions.source.previous_end)} and{" "}
              {range(r.sessions.source.current_start, r.sessions.source.current_end)}, in {r.sessions.source.time_zone}. Search data uses{" "}
              {r.source.time_zone}.
            </p>
            <dl>
              <dt>Sessions</dt>
              <dd>
                {r.sessions.previous ? number(r.sessions.previous.sessions) : "Unknown"} before,{" "}
                {r.sessions.current ? number(r.sessions.current.sessions) : "unknown"} now
              </dd>
              <dt>Key events</dt>
              <dd>
                {r.sessions.previous ? number(r.sessions.previous.key_events) : "Unknown"} before,{" "}
                {r.sessions.current ? number(r.sessions.current.key_events) : "unknown"} now
              </dd>
            </dl>
          </details>
        )}
      </section>
      {r.snapshots.length > 0 && (
        <section>
          <h2>Saved page text</h2>
          {r.snapshots.map((s, i) => (
            <details key={s.id} open={i === 0}>
              <summary>
                Version {s.version}, saved {day(s.captured_on)}
                {s.rendering !== "complete" && ", may not show the complete page"}
              </summary>
              <pre className="copy">{s.extracted_text ?? "This snapshot is still being read. Reload in a moment."}</pre>
            </details>
          ))}
        </section>
      )}
      <div className="cols">
        {canEdit ? (
          <section>
            <h2>{latest ? "Save a new version" : "Record your decision"}</h2>
            <Form key={latest?.version ?? 0} action={saveReview.bind(null, ...bind)} submit="Save decision">
              <input type="hidden" name="importId" value={r.source.id} />
              <input type="hidden" name="page" value={page} />
              <input type="hidden" name="expectedVersion" value={latest?.version ?? 0} />
              <Field label="Question the page should answer">
                <input name="question" defaultValue={latest?.question} maxLength={1000} />
              </Field>
              <Field label="Does the saved page answer it?">
                <select name="answerStatus" defaultValue={latest?.answer_status ?? "unknown"}>
                  <option value="unknown">Unknown</option>
                  <option value="covered">Covered</option>
                  <option value="partial">Partly covered</option>
                  <option value="missing">Missing, after reading the complete page</option>
                </select>
              </Field>
              <Field label="Snapshot used" hint={r.snapshots.length ? undefined : "Add a snapshot of this page under Content first."}>
                <select name="snapshotId" defaultValue={latest?.snapshot_id ?? ""}>
                  <option value="">None</option>
                  {r.snapshots.map((s) => (
                    <option key={s.id} value={s.id}>
                      Version {s.version}, saved {day(s.captured_on)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Exact passage" hint="Copy it from the saved page text. It must match word for word.">
                <textarea name="passage" defaultValue={latest?.passage ?? ""} maxLength={5000} />
              </Field>
              <Field label="Another possible explanation">
                <textarea name="alternativeExplanation" defaultValue={latest?.alternative_explanation} required maxLength={5000} />
              </Field>
              <Field label="Decision">
                <select name="decision" defaultValue={latest?.decision ?? "hold"}>
                  <option value="hold">Hold until there is more evidence</option>
                  <option value="leave_unchanged">Leave the page unchanged</option>
                  <option value="propose_edit">Propose one edit</option>
                  <option value="approve_edit">Approve the edit</option>
                  <option value="dismiss">Dismiss</option>
                </select>
              </Field>
              <Field label="Reason">
                <textarea name="reason" required maxLength={5000} />
              </Field>
              <details open={Boolean(latest?.proposed_edit)}>
                <summary>Edit and how to judge it</summary>
                <div className="stack">
                  <p className="facts">These are required to approve an edit. Fix them before anyone publishes.</p>
                  <Field label="Proposed edit">
                    <textarea name="proposedEdit" defaultValue={latest?.proposed_edit ?? ""} maxLength={5000} />
                  </Field>
                  <Field label="Main measure" hint="The result is checked against this measure.">
                    <select name="measure" defaultValue={latest?.measure ?? ""}>
                      <option value="">Not chosen</option>
                      <option value="clicks">Clicks</option>
                      <option value="ctr">CTR</option>
                    </select>
                  </Field>
                  <Field label="Guardrail" hint="What must not get worse.">
                    <input name="guardrail" defaultValue={latest?.guardrail ?? ""} maxLength={1000} />
                  </Field>
                  <Field label="Comparison pages" hint="One address per line, up to 10. Choose similar pages that will not change.">
                    <textarea name="comparisonPages" defaultValue={latest?.comparison_pages.join("\n")} />
                  </Field>
                  <Field label="Follow up on">
                    <input name="followUpOn" type="date" defaultValue={latest?.follow_up_on ?? ""} />
                  </Field>
                </div>
              </details>
            </Form>
          </section>
        ) : (
          <p>You can read this review. An editor or owner can change it.</p>
        )}
        <div className="stack" style={{ gap: "2rem" }}>
          {canEdit && canPublish && latest && (
            <section>
              <h2>Record the publication</h2>
              <p>Publish the edit in your own system first. This app never changes your site.</p>
              <Form action={recordPublication.bind(null, ...bind)} submit="Record publication">
                <input type="hidden" name="reviewId" value={r.reviewId ?? ""} />
                <input type="hidden" name="version" value={latest.version} />
                <Field label="Went live at" hint="In your local time.">
                  <input name="publishedAt" type="datetime-local" required />
                </Field>
                <Field label="Published version" hint="A link, version or change number from your system.">
                  <input name="contentVersion" required maxLength={200} />
                </Field>
                <Field label="Note">
                  <input name="note" maxLength={2000} />
                </Field>
              </Form>
            </section>
          )}
          {canEdit && publication && (
            <section>
              <h2>Record the result</h2>
              <p>A change after an edit does not prove that the edit caused it.</p>
              {!r.followUps.length && (
                <p className="facts">
                  No import can show a direction yet. One is offered here when its current window starts after the publication date and a
                  comparable window ends before it.
                </p>
              )}
              <Form action={recordOutcome.bind(null, ...bind)} submit="Record result">
                <input type="hidden" name="publicationId" value={publication.id} />
                <Field label="Follow-up import">
                  <select name="followUpImportId">
                    <option value="">None yet</option>
                    {r.followUps.map((f) => (
                      <option key={f.id} value={f.id}>
                        {range(f.current_start, f.current_end)}, revision {f.revision}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Result">
                  <select name="result" defaultValue="insufficient_evidence">
                    {Object.entries(results).map(([v, n]) => (
                      <option key={v} value={v}>
                        {n}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="What limits this conclusion?">
                  <textarea name="limitations" required maxLength={5000} />
                </Field>
              </Form>
            </section>
          )}
          <section>
            <h2>History</h2>
            {!r.versions.length && <p>No decision is recorded yet.</p>}
            {r.outcomes.map((o) => (
              <article className="item" key={o.id}>
                <div className="row">
                  <h3>Result: {results[o.result]}</h3>
                  <When at={o.recorded_at} />
                </div>
                {o.measured && <Measured m={o.measured} />}
                <p>{o.limitations}</p>
              </article>
            ))}
            {r.publications.map((p) => (
              <article className="item" key={p.id}>
                <h3>Version {p.review_version} published</h3>
                <p>
                  <When at={p.published_at} />, {p.content_version}
                </p>
                {p.note && <p>{p.note}</p>}
                {p.before_approval && (
                  <p className="notice">
                    This edit went live before its approval was saved. The measure may have been chosen after the numbers were known.
                  </p>
                )}
              </article>
            ))}
            {r.versions.map((v) => (
              <article className="item" key={v.version}>
                <div className="row">
                  <h3>
                    Version {v.version}: {words(v.decision)}
                  </h3>
                  <Tag>Answer: {words(v.answer_status).toLowerCase()}</Tag>
                </div>
                <p className="facts">
                  {v.author}, <When at={v.created_at} />
                </p>
                <p>{v.reason}</p>
                {v.question && (
                  <p>
                    <strong>Question: </strong>
                    {v.question}
                  </p>
                )}
                {v.passage && (
                  <blockquote>
                    {v.passage}
                    <br />
                    <span className="facts">Snapshot version {v.snapshot_version}</span>
                  </blockquote>
                )}
                {v.proposed_edit && (
                  <p>
                    <strong>Edit: </strong>
                    {v.proposed_edit}
                  </p>
                )}
                <p>
                  <strong>Other explanation: </strong>
                  {v.alternative_explanation}
                </p>
                {v.measure && (
                  <p className="facts">
                    Measure: {words(v.measure)}. Guardrail: {v.guardrail?.replace(/\.$/, "")}. Follow up on{" "}
                    {v.follow_up_on ? day(v.follow_up_on) : "no date"}.
                    {v.comparison_pages.length > 0 && ` Compare with ${v.comparison_pages.map(pathOf).join(", ")}.`}
                  </p>
                )}
                <details>
                  <summary>Recorded observation</summary>
                  <p>{v.observation}</p>
                </details>
              </article>
            ))}
          </section>
          {r.earlier.length > 0 && (
            <section>
              <h2>Decisions from other dates</h2>
              <ul>
                {r.earlier.map((e) => (
                  <li key={e.import_id}>
                    <Link href={`${base}/review?import=${e.import_id}&page=${encodeURIComponent(page)}`}>
                      {range(e.current_start, e.current_end)}
                    </Link>
                    : {words(e.decision).toLowerCase()}
                    {e.result && `, result: ${results[e.result]?.toLowerCase()}`}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
