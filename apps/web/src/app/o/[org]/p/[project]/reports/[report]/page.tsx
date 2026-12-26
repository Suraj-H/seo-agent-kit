import Link from "next/link";
import { getReport } from "@/server/ops/reports";
import { found, projectPage } from "@/server/page";
import { number, pathOf, When, words } from "@/ui/bits";
import { Form } from "@/ui/form";
import { removeReport } from "../../../../../../actions";
export const metadata = { title: "Report" };
export default async function Page({ params }: { params: Promise<{ org: string; project: string; report: string }> }) {
  const { t, project, base, canEdit, organization } = await projectPage(params);
  const r = await found(getReport(t, project.id, (await params).report));
  const { source, summary, pages, recommendations, reviews, notes, pagesIncluded } = r.body;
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
        {number(summary.declines)} of {number(summary.pages)} pages lost clicks. {number(summary.excluded)} could not be compared.
      </p>
      <section>
        <h2>Decisions</h2>
        {reviews.length ? (
          reviews.map((v) => (
            <article className="item" key={v.page}>
              <h3>
                {pathOf(v.page)}: {words(v.decision)}
              </h3>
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
          <h2>Suggested next steps</h2>
          {recommendations.map((x) => (
            <article className="item" key={x.page + x.title}>
              <h3>{x.title}</h3>
              <p>{pathOf(x.page)}</p>
              <p>{x.text}</p>
              <p>
                <strong>Next: </strong>
                {x.next}
              </p>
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
                <th className="n">Clicks before</th>
                <th className="n">Clicks now</th>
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
                  <td>{p.status}</td>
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
          <dt>Report checksum</dt>
          <dd>{r.body_sha256}</dd>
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
