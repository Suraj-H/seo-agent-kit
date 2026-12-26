import Link from "next/link";
import { coverage, listQuestions, listSnapshots, questionCandidates } from "@/server/ops/content";
import { projectPage } from "@/server/page";
import { day, Empty, Field, number, pathOf, Tag, words } from "@/ui/bits";
import { Form, Refresh } from "@/ui/form";
import { addQuestion, addSnapshot, answerQuestion, removeQuestion } from "../../../../../actions";
export const metadata = { title: "Content" };

export default async function Page({ params }: { params: Promise<{ org: string; project: string }> }) {
  const { t, project, base, canEdit, organization } = await projectPage(params);
  const [snapshots, questions, candidates] = await Promise.all([
    listSnapshots(t, project.id),
    listQuestions(t, project.id),
    questionCandidates(t, project.id),
  ]);
  const c = coverage(questions);
  const bind = [organization.id, project.id] as const;
  return (
    <main id="content">
      <h1>Content</h1>
      <Refresh active={snapshots.some((s) => !s.rule_version && !s.failed)} />
      <section>
        <h2>Questions your pages should answer</h2>
        {questions.length ? (
          <>
            <p>
              <strong>
                {c.share === null
                  ? "No question is reviewed yet."
                  : `${c.covered} of ${c.evaluated} reviewed questions are covered (${Math.round(c.share * 100)}%).`}
              </strong>{" "}
              {c.partial} partly covered, {c.missing} missing. Not counted: {c.unknown} unknown, {c.unreviewed} not reviewed.
            </p>
            {questions.map((q) => {
              const own = snapshots.filter((s) => s.page === q.page);
              return (
                <article className="item" key={q.id}>
                  <div className="row">
                    <h3>{q.text}</h3>
                    <Tag tone={q.status === "covered" ? "good" : q.status === "missing" ? "bad" : undefined}>
                      {q.status ? words(q.status) : "Not reviewed"}
                    </Tag>
                  </div>
                  <p className="facts">
                    {pathOf(q.page)}
                    {q.origin === "search_query" && ", from a real search"}
                    {q.snapshot_version !== null && `, checked in version ${q.snapshot_version}`}
                    {q.snapshot_version !== null &&
                      q.latest_version !== null &&
                      q.latest_version > q.snapshot_version &&
                      `. Version ${q.latest_version} is newer, so check again.`}
                  </p>
                  {q.passage && <blockquote>{q.passage}</blockquote>}
                  {canEdit && (
                    <details>
                      <summary>Review the answer</summary>
                      <div className="stack">
                        {own.length ? (
                          <Form action={answerQuestion.bind(null, ...bind)} submit="Save answer">
                            <input type="hidden" name="questionId" value={q.id} />
                            <Field label="Snapshot">
                              <select name="snapshotId">
                                {own.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    Version {s.version}, saved {day(s.captured_on)}
                                  </option>
                                ))}
                              </select>
                            </Field>
                            <p>
                              <Link href={`${base}/content/${own[0]?.id}`}>Read the latest snapshot</Link>
                            </p>
                            <Field label="Does the page answer it?">
                              <select name="status" defaultValue="unknown">
                                <option value="unknown">Unknown</option>
                                <option value="covered">Covered</option>
                                <option value="partial">Partly covered</option>
                                <option value="missing">Missing, after reading the complete page</option>
                              </select>
                            </Field>
                            <Field label="Exact passage" hint="Required for covered and partly covered.">
                              <textarea name="passage" maxLength={5000} />
                            </Field>
                          </Form>
                        ) : (
                          <p>Add a snapshot of this page first.</p>
                        )}
                        <Form
                          action={removeQuestion.bind(null, ...bind, q.id)}
                          submit="Remove question"
                          danger
                          confirm="Remove this question and its reviewed answers?"
                        />
                      </div>
                    </details>
                  )}
                </article>
              );
            })}
          </>
        ) : (
          <Empty title="No questions yet">
            <p>Add a question that a page should answer. Then check the saved page text for the exact answer.</p>
          </Empty>
        )}
        {canEdit && (
          <details open={!questions.length}>
            <summary>Add a question</summary>
            <Form action={addQuestion.bind(null, ...bind)} submit="Add question">
              <Field label="Question">
                <input name="text" required maxLength={1000} />
              </Field>
              <Field label="Page address">
                <input name="page" type="url" required placeholder={`${project.origin}/page`} />
              </Field>
            </Form>
          </details>
        )}
        {canEdit && candidates.length > 0 && (
          <details>
            <summary>Searches worded as questions ({candidates.length})</summary>
            <p className="facts">People searched for these and saw your page. Add the ones that belong on it.</p>
            {candidates.map((x) => (
              <div className="row" key={x.page + x.query}>
                <span>
                  “{x.query}” on {pathOf(x.page)}, {number(x.impressions)} impressions
                </span>
                <Form action={addQuestion.bind(null, ...bind)} submit="Add" quiet className="row">
                  <input type="hidden" name="text" value={x.query} />
                  <input type="hidden" name="page" value={x.page} />
                  <input type="hidden" name="origin" value="search_query" />
                </Form>
              </div>
            ))}
          </details>
        )}
      </section>
      <section>
        <h2>Page snapshots</h2>
        {snapshots.length ? (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Page</th>
                  <th>Version</th>
                  <th>Saved on</th>
                  <th>Shows</th>
                  <th>Checks</th>
                </tr>
              </thead>
              <tbody>
                {snapshots.map((s) => (
                  <tr key={s.id}>
                    <td className="url">
                      <Link href={`${base}/content/${s.id}`}>{pathOf(s.page)}</Link>
                    </td>
                    <td>{s.version}</td>
                    <td>{day(s.captured_on)}</td>
                    <td>{s.rendering === "complete" ? "Complete page" : s.rendering === "source_only" ? "Source only" : "Unknown"}</td>
                    <td>
                      {s.rule_version
                        ? s.attention
                          ? `${s.attention} to look at`
                          : "Nothing to fix found"
                        : s.failed
                          ? "Could not be read"
                          : "Reading"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>No page is saved yet. This app does not visit your site, so you supply the page.</p>
        )}
        {canEdit && (
          <details open={!snapshots.length}>
            <summary>Add a page snapshot</summary>
            <Form action={addSnapshot.bind(null, ...bind)} submit="Save snapshot">
              <Field label="Page address">
                <input name="page" type="url" required placeholder={`${project.origin}/page`} />
              </Field>
              <Field label="Saved on">
                <input name="capturedOn" type="date" required />
              </Field>
              <Field label="Format">
                <select name="mediaType">
                  <option value="text/html">HTML</option>
                  <option value="text/plain">Plain text</option>
                </select>
              </Field>
              <Field label="What does the file show?" hint="Only a complete page can prove that an answer is missing.">
                <select name="rendering" defaultValue="unknown">
                  <option value="complete">The complete page, after scripts ran</option>
                  <option value="source_only">Page source only</option>
                  <option value="unknown">I am not sure</option>
                </select>
              </Field>
              <Field label="Page file">
                <input name="file" type="file" accept=".html,.htm,.txt,text/html,text/plain" />
              </Field>
              <Field label="Or paste the content">
                <textarea name="body" />
              </Field>
            </Form>
          </details>
        )}
      </section>
    </main>
  );
}
