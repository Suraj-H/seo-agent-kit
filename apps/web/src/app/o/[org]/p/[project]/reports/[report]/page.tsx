import Link from "next/link";
import { getReport } from "@/server/ops/reports";
import { found, projectPage } from "@/server/page";
import { day, number, pathOf, range, Tag, When, words } from "@/ui/bits";
import { Form } from "@/ui/form";
import { removeReport } from "../../../../../../actions";
export const metadata = { title: "Report" };
export default async function Page({ params }: { params: Promise<{ org: string; project: string; report: string }> }) {
  const { t, project, base, canEdit, organization } = await projectPage(params);
  const r = await found(getReport(t, project.id, (await params).report));
  const { source, summary, pages, recommendations, reviews, notes, pagesIncluded } = r.body;
  const [before, now] = [
    range(String(source.previous_start), String(source.previous_end)),
    range(String(source.current_start), String(source.current_end)),
  ];
  const side = (s: { clicks: number } | null) => (s ? number(s.clicks) : "Unknown");
  return (
    <main id="content">
      <div className="head">
        <div>
          <p className="no-print">
            <Link href={`${base}/reports`}>Reports</Link>
          </p>
          <h1>{r.title}</h1>
          <p className="lead">
            {project.name}, evidence as of <When at={r.cutoff} />
          </p>
        </div>
        <div className="row no-print">
          <a className="button quiet" href={`${base}/reports/${r.id}/download?format=csv`}>
            Download CSV
          </a>
          <a className="button quiet" href={`${base}/reports/${r.id}/download?format=json`}>
            Download JSON
          </a>
        </div>
      </div>
      <p>
        <strong>{now}</strong> compared with {before}. Import revision {String(source.revision)}.
      </p>
      <p>
        {number(summary.declines)} of {number(summary.pages)} pages lost clicks. {number(summary.excluded)} could not be compared.
        {summary.finished ? ` ${number(summary.finished)} finished pages are not counted here.` : ""}
      </p>
      <section>
        <h2>Decisions</h2>
        {reviews.length ? (
          reviews.map((v) => (
            <article className="item" key={`${v.windowEnd} ${v.page} ${v.version}`}>
              <h3>
                {pathOf(v.page)}: {words(v.decision)}
              </h3>
              {v.windowEnd && v.windowEnd !== source.current_end && (
                <p className="facts">Decided on earlier data: {range(v.windowStart, v.windowEnd)}</p>
              )}
              <p>{v.reason}</p>
              <p className="facts">{v.observation}</p>
              <p>
                <strong>Other explanation: </strong>
                {v.alternative}
              </p>
              {v.publishedAt && (
                <p>
                  Published <When at={v.publishedAt} />. Result: {v.outcome ? `${words(v.outcome)}. ${v.limitations}` : "not recorded yet"}
                </p>
              )}
            </article>
          ))
        ) : (
          <p>No decision was recorded.</p>
        )}
      </section>
      {recommendations.length > 0 && (
        <section>
          <h2>Suggestions and what was decided</h2>
          {recommendations.map((x) => (
            <article className="item" key={x.page + x.title}>
              <div className="row">
                <h3>{x.title}</h3>
                <Tag tone={x.decision === "accepted" ? "good" : undefined}>{x.decision ? words(x.decision) : "Not decided"}</Tag>
              </div>
              <p>{pathOf(x.page)}</p>
              <p>{x.text}</p>
              {x.otherCause && (
                <p>
                  <strong>Another possible cause, picked by an AI model from a fixed list: </strong>
                  {x.otherCause}
                </p>
              )}
              {x.decision === "dismissed" ? (
                <p>Dismissed: {x.decisionReason}</p>
              ) : (
                <p>
                  <strong>Next: </strong>
                  {x.next}
                </p>
              )}
              {x.missing.length > 0 && <p className="facts">Not available for this suggestion: {x.missing.join(", ")}.</p>}
            </article>
          ))}
        </section>
      )}
      <section>
        <h2>Pages</h2>
        <p className="facts">{pagesIncluded}</p>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Page</th>
                <th className="n">Clicks, {before}</th>
                <th className="n">Clicks, {now}</th>
                <th className="n">Lost</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {pages.map((p) => (
                <tr key={p.page}>
                  <td className="url">{pathOf(p.page)}</td>
                  <td className="n">{side(p.previous)}</td>
                  <td className="n">{side(p.current)}</td>
                  <td className="n">{p.loss === null ? "Not calculated" : number(p.loss)}</td>
                  <td>
                    {p.status}
                    {p.finished && p.endsOn && `, ended ${day(p.endsOn)}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section>
        <h2>Source and limits</h2>
        <ul>
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
        <dl>
          {(["label", "property", "filters", "time_zone", "coverage", "exported_on", "source_revision", "input_sha256"] as const).map(
            (k) => (
              <div key={k} style={{ display: "contents" }}>
                <dt>{words(k)}</dt>
                <dd>{String(source[k])}</dd>
              </div>
            ),
          )}
        </dl>
      </section>
      {canEdit && (
        <div className="no-print">
          <Form
            action={removeReport.bind(null, organization.id, project.id, r.id)}
            submit="Delete report"
            danger
            confirm="Delete this report? This cannot be undone."
          />
        </div>
      )}
    </main>
  );
}
