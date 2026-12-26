import Link from "next/link";
import { compare, type PageRow, propertyTotals } from "@/server/ops/imports";
import { listRecommendations } from "@/server/ops/recommendations";
import { listReviews } from "@/server/ops/reviews";
import { listJobs } from "@/server/ops/workspace";
import { found, projectPage } from "@/server/page";
import { fill, templates } from "@/shared/recommend";
import { day, Empty, Field, number, Pair, pathOf, percent, Tag, Totals, words } from "@/ui/bits";
import { Form, Refresh } from "@/ui/form";
import { Source } from "@/ui/source";
import { decideRecommendation, refreshRecommendations, requestWording } from "../../../../actions";
export const metadata = { title: "Weekly review" };

const change = (r: PageRow) =>
  r.loss === null ? r.status : r.loss > 0 ? `${number(r.loss)} fewer clicks` : r.loss < 0 ? `${number(-r.loss)} more clicks` : "No change";

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ org: string; project: string }>;
  searchParams: Promise<{ import?: string; after?: string }>;
}) {
  const { t, project, base, canEdit, organization } = await projectPage(params);
  const q = await searchParams;
  const [comparison, reviews, jobs, suggested] = await Promise.all([
    found(compare(t, project.id, q.import, q.after)),
    listReviews(t, project.id),
    listJobs(t, project.id),
    listRecommendations(t, project.id),
  ]);
  const active = jobs.some(
    (j) =>
      ["queued", "running"].includes(j.status) &&
      ["import", "google_sync", "explain"].includes(j.kind) &&
      j.run_after.getTime() < Date.now() + 60_000,
  );
  if (!comparison)
    return (
      <main id="content">
        <h1>Weekly review</h1>
        <Refresh active={active} />
        <Empty title="Add page data to start">
          <p>Upload two matching Search Console periods, or connect Search Console. Then this page lists the clicks each page lost.</p>
          <Link className="button" href={`${base}/sources`}>
            Add a source
          </Link>
        </Empty>
      </main>
    );
  const { source, summary, rows, next } = comparison;
  const totals = await propertyTotals(t, source.id);
  const reviewed = new Map(reviews.filter((r) => r.import_id === source.id).map((r) => [r.page, r]));
  const max = Math.max(1, ...rows.flatMap((r) => [r.previous?.clicks ?? 0, r.current?.clicks ?? 0]));
  const open = reviews.filter((r) => !r.result && (r.decision === "approve_edit" || r.decision === "propose_edit"));
  const items = suggested.source?.id === source.id ? suggested.items : [];
  return (
    <main id="content">
      <Refresh active={active} />
      <div className="head">
        <div>
          <h1>
            {number(summary.declines)} {summary.declines === 1 ? "page" : "pages"} lost clicks
          </h1>
          <p className="lead">
            {number(summary.pages)} pages in this source. {number(summary.excluded)} cannot be compared. A decline alone does not justify an
            edit.
          </p>
        </div>
      </div>
      <Source source={source} />
      {totals && (
        <section>
          <h2>Whole property</h2>
          <Totals days={totals} split={source.current_start} />
          <p className="facts">These totals include pages outside this project’s site. They will not equal the sum of the page rows.</p>
        </section>
      )}
      <section>
        <h2>Pages by clicks lost</h2>
        <ul className="pages">
          {rows.map((r) => {
            const review = reviewed.get(r.page);
            return (
              <li key={r.page}>
                <div>
                  <Link className="url" href={`${base}/review?import=${source.id}&page=${encodeURIComponent(r.page)}`}>
                    {pathOf(r.page)}
                  </Link>
                  {review && (
                    <p className="facts">
                      {words(review.decision)}, version {review.version}
                    </p>
                  )}
                </div>
                <Pair previous={r.previous} current={r.current} max={max} />
                <div>
                  <p className={r.loss !== null && r.loss > 0 ? "loss bad" : "loss"}>{change(r)}</p>
                  {r.previous && r.current && (
                    <p className="facts">
                      CTR {percent(r.previous.clicks, r.previous.impressions)} before, {percent(r.current.clicks, r.current.impressions)}{" "}
                      now
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
        <div className="row">
          {q.after && <Link href={`${base}?import=${source.id}`}>Back to the first pages</Link>}
          {next && (
            <Link className="button quiet" href={`${base}?import=${source.id}&after=${next}`}>
              Show more pages
            </Link>
          )}
        </div>
      </section>
      <section>
        <div className="head">
          <div>
            <h2>Suggested next steps</h2>
            <p className="facts">Fixed rules choose these from the recorded numbers. They are ideas to check, not conclusions.</p>
          </div>
          {canEdit && source.state === "published" && (
            <Form action={refreshRecommendations.bind(null, organization.id, project.id, source.id)} submit="Find suggestions" quiet />
          )}
        </div>
        {items.map((r) => (
          <article className="item" key={r.id}>
            <div className="row">
              <h3>{templates[r.rule].title}</h3>
              {r.decision && <Tag tone={r.decision === "accepted" ? "good" : undefined}>{words(r.decision)}</Tag>}
              {r.explanation_source === "model" && <Tag>Wording by an AI model, numbers from your data</Tag>}
            </div>
            <p>
              <Link href={`${base}/review?import=${r.import_id}&page=${encodeURIComponent(r.page)}`}>{pathOf(r.page)}</Link>
            </p>
            <p>{fill(r.explanation ?? templates[r.rule].text, r.facts)}</p>
            <p>
              <strong>Next: </strong>
              {templates[r.rule].next}
            </p>
            {r.sources_missing.length > 0 && <p className="facts">Not available for this suggestion: {r.sources_missing.join(", ")}.</p>}
            {r.decision_reason && <p className="facts">Reason: {r.decision_reason}</p>}
            {r.wording && r.explanation_source === "template" && <p className="facts">Model wording {r.wording}</p>}
            {canEdit && (
              <details>
                <summary>Decide</summary>
                <div className="stack">
                  <Form action={decideRecommendation.bind(null, organization.id, project.id)} submit="Save decision">
                    <input type="hidden" name="id" value={r.id} />
                    <Field label="Decision">
                      <select name="decision">
                        <option value="accepted">Accept as a next step</option>
                        <option value="dismissed">Dismiss</option>
                      </select>
                    </Field>
                    <Field label="Reason">
                      <textarea name="reason" required maxLength={2000} />
                    </Field>
                  </Form>
                  {!r.wording && (
                    <Form action={requestWording.bind(null, organization.id, project.id, r.id)} submit="Ask for model wording" quiet />
                  )}
                </div>
              </details>
            )}
          </article>
        ))}
      </section>
      {open.length > 0 && (
        <section>
          <h2>Edits waiting for a result</h2>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Page</th>
                  <th>State</th>
                  <th>Follow up on</th>
                </tr>
              </thead>
              <tbody>
                {open.map((r) => (
                  <tr key={r.import_id + r.page}>
                    <td className="url">
                      <Link href={`${base}/review?import=${r.import_id}&page=${encodeURIComponent(r.page)}`}>{pathOf(r.page)}</Link>
                    </td>
                    <td>{r.published_at ? "Published" : words(r.decision)}</td>
                    <td>{r.follow_up_on ? day(r.follow_up_on) : "Not set"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </main>
  );
}
