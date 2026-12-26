import Link from "next/link";
import { listConnections } from "@/server/ops/google";
import { compare, type PageRow, propertyTotals } from "@/server/ops/imports";
import { listRecommendations, SUGGESTION_LIMIT } from "@/server/ops/recommendations";
import { weeklyReviews } from "@/server/ops/reviews";
import { listJobs } from "@/server/ops/workspace";
import { found, projectPage } from "@/server/page";
import { fill, templates } from "@/shared/recommend";
import { day, Empty, Field, number, Pair, pathOf, percent, range, Tag, Totals, words } from "@/ui/bits";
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
  searchParams: Promise<{ import?: string; after?: string; show?: string }>;
}) {
  const { t, project, base, canEdit, organization } = await projectPage(params);
  const q = await searchParams;
  const finished = q.show === "finished";
  const [comparison, jobs, connections] = await Promise.all([
    found(compare(t, project.id, q.import, q.after, finished)),
    listJobs(t, project.id),
    listConnections(t, project.id),
  ]);
  const active = jobs.some(
    (j) =>
      ["queued", "running"].includes(j.status) &&
      ["import", "google_sync", "explain"].includes(j.kind) &&
      j.run_after.getTime() < Date.now() + 60_000,
  );
  // The newest attempt of each kind. A failure that a later attempt repaired is not shown.
  const failed = ["import", "google_sync"]
    .map((kind) => jobs.find((j) => j.kind === kind && !["queued", "running", "cancelled"].includes(j.status)))
    .filter((j) => j?.status === "failed");
  const lost = connections.filter((c) => c.state === "reconnect_needed");
  const problems = (failed.length > 0 || lost.length > 0) && (
    <div className="notice">
      {lost.map((c) => (
        <p key={c.id}>
          Google access for {c.provider === "gsc" ? "Search Console" : "Google Analytics"} has ended, so no new data arrives.
        </p>
      ))}
      {failed.map((j) => (
        <p key={j?.id}>
          The last {j?.kind === "import" ? "upload was refused" : "Google sync failed"}. {j?.error_message}
        </p>
      ))}
      <p>
        <Link href={`${base}/sources`}>Open Sources</Link>
      </p>
    </div>
  );
  if (!comparison)
    return (
      <main id="content">
        <h1>Weekly review</h1>
        <Refresh active={active} />
        {problems}
        <Empty title="Add page data to start">
          <p>Upload two matching Search Console periods, or connect Search Console. Then this page lists the clicks each page lost.</p>
          <Link className="button" href={`${base}/sources`}>
            Add a source
          </Link>
        </Empty>
      </main>
    );
  const { source, summary, rows, next } = comparison;
  const [totals, items, reviews] = await Promise.all([
    propertyTotals(t, source.id),
    listRecommendations(t, source.id),
    weeklyReviews(
      t,
      project.id,
      source.id,
      rows.map((r) => r.page),
    ),
  ]);
  const anyDates = summary.finished + summary.dated > 0;
  const list = (show = "") => `${base}?import=${source.id}${show && `&show=${show}`}`;
  const reviewed = new Map(reviews.here.map((r) => [r.page, r]));
  const earlier = new Map(reviews.earlier.map((r) => [r.page, r]));
  const max = Math.max(1, ...rows.flatMap((r) => [r.previous?.clicks ?? 0, r.current?.clicks ?? 0]));
  return (
    <main id="content">
      <Refresh active={active} />
      <div className="head">
        <div>
          <h1>
            {number(summary.declines)} {summary.declines === 1 ? "page" : "pages"} lost clicks
          </h1>
          <p className="lead">
            {number(summary.pages)} {summary.finished > 0 && "current "}pages in this source. {number(summary.excluded)} cannot be compared.
            {summary.finished > 0 && ` ${number(summary.finished)} finished pages are listed apart.`} A decline alone does not justify an
            edit.
          </p>
        </div>
      </div>
      {problems}
      <Source source={source} />
      {totals && (
        <section>
          <h2>Whole property</h2>
          <Totals days={totals} split={source.current_start} />
          <p className="facts">These totals include pages outside this project’s site. They will not equal the sum of the page rows.</p>
        </section>
      )}
      <section>
        <h2>{finished ? "Finished pages by clicks lost" : "Pages by clicks lost"}</h2>
        {(summary.finished > 0 || finished) && (
          <>
            <p className="row">
              {finished ? (
                <Link href={list()}>Show the {number(summary.pages)} current pages</Link>
              ) : (
                <Link href={list("finished")}>
                  Show the {number(summary.finished)} finished pages, {number(summary.finishedDeclines)} of them lost clicks
                </Link>
              )}
            </p>
            <p className="facts">
              {finished
                ? `The end date of these pages is before ${day(source.current_end)}, so fewer clicks are expected.`
                : `${number(summary.pages - summary.dated)} of these pages have no known end date. They stay here, because nothing shows that they are finished.`}
            </p>
          </>
        )}
        <ul className="pages">
          {rows.map((r) => {
            const review = reviewed.get(r.page);
            const before = earlier.get(r.page);
            return (
              <li key={r.page}>
                <div>
                  <Link className="url" href={`${base}/review?import=${source.id}&page=${encodeURIComponent(r.page)}`}>
                    {pathOf(r.page)}
                  </Link>
                  {r.endsOn ? (
                    <p className="facts">
                      {r.finished ? "Ended" : "Ends"} {day(r.endsOn)}
                    </p>
                  ) : (
                    anyDates && <p className="facts">End date unknown</p>
                  )}
                  {review && (
                    <p className="facts">
                      {words(review.decision)}, version {review.version}
                    </p>
                  )}
                  {!review && before && (
                    <p className="facts">
                      Other dates, {range(before.current_start, before.current_end)}: {words(before.decision).toLowerCase()}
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
          {q.after && <Link href={list(finished ? "finished" : "")}>Back to the first pages</Link>}
          {next && (
            <Link className="button quiet" href={`${list(finished ? "finished" : "")}&after=${next}`}>
              Show more pages
            </Link>
          )}
        </div>
      </section>
      <section>
        <div className="head">
          <div>
            <h2>Suggested next steps</h2>
            <p className="facts">
              Fixed rules choose these from the recorded numbers. They are ideas to check, not conclusions. Only the {SUGGESTION_LIMIT}{" "}
              pages with the largest losses are considered{anyDates && ", without finished pages"}.
            </p>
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
            </div>
            <p>
              <Link href={`${base}/review?import=${r.import_id}&page=${encodeURIComponent(r.page)}`}>{pathOf(r.page)}</Link>
            </p>
            <p>{fill(templates[r.rule].text, r.facts)}</p>
            {r.explanation && (
              <p>
                <strong>Another possible cause, picked by an AI model from a fixed list: </strong>
                {r.explanation}
              </p>
            )}
            <p>
              <strong>Next: </strong>
              {templates[r.rule].next}
            </p>
            {r.sources_missing.length > 0 && <p className="facts">Not available for this suggestion: {r.sources_missing.join(", ")}.</p>}
            {r.decision_reason && <p className="facts">Reason: {r.decision_reason}</p>}
            {r.wording && !r.explanation && <p className="facts">Another possible cause: {r.wording}</p>}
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
                    <Form
                      action={requestWording.bind(null, organization.id, project.id, r.id)}
                      submit="Ask for another possible cause"
                      quiet
                    />
                  )}
                </div>
              </details>
            )}
          </article>
        ))}
      </section>
      {reviews.open.length > 0 && (
        <section>
          <h2>Edits waiting for a result</h2>
          <p className="facts">
            An edit stays here until a result other than “Insufficient evidence” is recorded, or its review is dismissed.
          </p>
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
                {reviews.open.map((r) => (
                  <tr key={r.import_id + r.page}>
                    <td className="url">
                      <Link href={`${base}/review?import=${r.import_id}&page=${encodeURIComponent(r.page)}`}>{pathOf(r.page)}</Link>
                    </td>
                    <td>{!r.published_at ? words(r.decision) : r.result ? "Published, not enough evidence yet" : "Published"}</td>
                    <td>
                      {r.follow_up_on ? day(r.follow_up_on) : "Not set"} {r.due && <Tag tone="note">Due</Tag>}
                    </td>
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
