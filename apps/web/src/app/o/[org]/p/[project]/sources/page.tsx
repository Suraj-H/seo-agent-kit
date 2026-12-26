import Link from "next/link";
import { countDates } from "@/server/ops/dates";
import { type Connection, listConnections } from "@/server/ops/google";
import { listImports } from "@/server/ops/imports";
import { listJobs } from "@/server/ops/workspace";
import { projectPage } from "@/server/page";
import { Field, number, range, Tag, When, words } from "@/ui/bits";
import { Form, Refresh } from "@/ui/form";
import { sourceNames } from "@/ui/source";
import {
  connectGoogle,
  controlJob,
  disconnect,
  selectProperty,
  syncNow,
  uploadDates,
  uploadImport,
  withdrawImport,
} from "../../../../../actions";
export const metadata = { title: "Sources" };

const jobNames: Record<string, string> = {
  import: "Check an upload",
  inspect_snapshot: "Read a page snapshot",
  google_properties: "List Google properties",
  google_sync: "Sync from Google",
  geo_observe: "Ask an AI provider",
  explain: "Write suggestion text",
  delete_project: "Delete the project",
};
const products = [
  ["gsc", "Search Console", "Clicks, impressions, searches and Google AI features."],
  ["ga4", "Google Analytics", "Visits and key events from Google organic search. Kept apart from clicks."],
] as const;

export default async function Page({ params }: { params: Promise<{ org: string; project: string }> }) {
  const { t, project, base, canEdit, isOwner, organization } = await projectPage(params);
  const [connections, imports, jobs, dated] = await Promise.all([
    listConnections(t, project.id),
    listImports(t, project.id),
    listJobs(t, project.id),
    countDates(t, project.id),
  ]);
  const bind = [organization.id, project.id] as const;
  const owner = isOwner && !project.archived;
  const state = (c: Connection) =>
    c.state === "active" ? (
      <Tag tone="good">Connected</Tag>
    ) : c.state === "reconnect_needed" ? (
      <Tag tone="bad">Google access ended</Tag>
    ) : c.state === "disconnected" ? (
      <Tag>Disconnected</Tag>
    ) : (
      <Tag tone="note">Choose a property</Tag>
    );
  return (
    <main id="content">
      <div className="head">
        <div>
          <h1>Sources</h1>
          <p className="lead">Data for {project.origin}</p>
        </div>
      </div>
      <Refresh active={jobs.some((j) => ["queued", "running"].includes(j.status) && j.run_after.getTime() < Date.now() + 60_000)} />
      <section>
        <h2>Google connections</h2>
        <p>
          Access is read-only. It is separate from how you sign in here. Disconnecting deletes our copy of the access. To end it at Google
          too, remove this app in your{" "}
          <a href="https://myaccount.google.com/permissions" target="_blank" rel="noreferrer noopener">
            Google account permissions
          </a>
          .
        </p>
        <div className="cols">
          {products.map(([provider, name, about]) => {
            const c = connections.find((x) => x.provider === provider);
            const live = c && c.state !== "disconnected";
            return (
              <article className="item" key={provider}>
                <div className="row">
                  <h3>{name}</h3>
                  {c ? state(c) : <Tag>Not connected</Tag>}
                </div>
                <p className="facts">{about}</p>
                {live && c.property && (
                  <dl>
                    <dt>Property</dt>
                    <dd>
                      {c.property_name} ({c.property})
                    </dd>
                    {c.property_time_zone && (
                      <>
                        <dt>Time zone</dt>
                        <dd>{c.property_time_zone}</dd>
                      </>
                    )}
                    <dt>Last sync</dt>
                    <dd>{c.last_synced_at ? <When at={c.last_synced_at} /> : "Not synced yet"}</dd>
                  </dl>
                )}
                {c?.state === "choose_property" && !c.discovering && !c.available_properties.length && (
                  <p className="notice">This Google account has no property you can read. Connect with a different account.</p>
                )}
                {owner && live && c.available_properties.length > 0 && c.state !== "reconnect_needed" && (
                  <Form
                    action={selectProperty.bind(null, ...bind, c.id)}
                    submit={c.property ? "Change property" : "Use this property"}
                    quiet={Boolean(c.property)}
                  >
                    <Field label="Property for this site" hint={`Check that it measures ${project.origin}.`}>
                      <select name="property" defaultValue={c.property ?? ""} required>
                        <option value="" disabled>
                          Choose a property
                        </option>
                        {c.available_properties.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name === p.id ? p.id : `${p.name} (${p.id})`}
                          </option>
                        ))}
                      </select>
                    </Field>
                  </Form>
                )}
                <div className="row">
                  {canEdit && c?.state === "active" && <Form action={syncNow.bind(null, ...bind, c.id)} submit="Sync now" />}
                  {owner && (!live || c.state === "reconnect_needed") && (
                    <Form action={connectGoogle.bind(null, ...bind, provider)} submit={c ? "Connect again" : `Connect ${name}`} />
                  )}
                  {owner && live && (
                    <Form
                      action={disconnect.bind(null, ...bind, c.id)}
                      submit="Disconnect"
                      danger
                      confirm={`Disconnect ${name}? Waiting work is cancelled. Saved imports are kept.`}
                    />
                  )}
                </div>
              </article>
            );
          })}
        </div>
        {!isOwner && <p className="facts">Only an owner can connect or disconnect Google.</p>}
      </section>
      {canEdit && (
        <section>
          <h2>Upload page data</h2>
          <p>
            Add two files: a periods file that says what the data covers, and a pages file with one row for each page, window and scope.
          </p>
          <details>
            <summary>File format</summary>
            <div className="stack">
              <p>The periods file is JSON:</p>
              <pre className="copy">
                {JSON.stringify(
                  {
                    site: project.origin,
                    label: "AUTHORISED",
                    property: "sc-domain:example.com",
                    timezone: "America/Los_Angeles",
                    type: "web",
                    grain: "page",
                    filters: "all devices and countries",
                    previous: ["2026-10-05", "2026-11-01"],
                    current: ["2026-11-02", "2026-11-29"],
                    final: true,
                    coverage: "partial",
                    exported: "2026-12-06",
                    revision: "export-1",
                  },
                  null,
                  2,
                )}
              </pre>
              <p>
                The pages file is CSV with this header. Use overall or generativeAi as the scope. Leave out rows you do not have; do not
                write zero for them.
              </p>
              <pre className="copy">window,scope,page,clicks,impressions</pre>
            </div>
          </details>
          <Form action={uploadImport.bind(null, ...bind)} submit="Upload files">
            <Field label="Periods file (JSON)">
              <input name="periods" type="file" accept=".json,application/json" required />
            </Field>
            <Field label="Pages file (CSV, up to 5 MB)">
              <input name="pages" type="file" accept=".csv,text/csv" required />
            </Field>
          </Form>
        </section>
      )}
      <section>
        <h2>Page end dates</h2>
        <p>
          Some pages stop being useful on a day, such as an event, an offer or a job. With their end dates, the weekly review lists finished
          pages apart from the pages you can still improve.{" "}
          {dated ? `${number(dated)} pages have an end date.` : "No page has an end date yet."}
        </p>
        {canEdit && (
          <>
            <p className="facts">
              The file is CSV with this header and full page addresses. It replaces the earlier list. Leave out pages without an end date.
            </p>
            <pre className="copy">{`page,ends_on\n${project.origin}/events/spring-run,2026-11-29`}</pre>
            <Form action={uploadDates.bind(null, ...bind)} submit="Save end dates">
              <Field label="End dates file (CSV, up to 5 MB)">
                <input name="dates" type="file" accept=".csv,text/csv" required />
              </Field>
            </Form>
          </>
        )}
      </section>
      <section>
        <h2>Imports</h2>
        {imports.length ? (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Source</th>
                  <th>Current window</th>
                  <th>Revision</th>
                  <th>State</th>
                  <th>Added</th>
                </tr>
              </thead>
              <tbody>
                {imports.map((i) => (
                  <tr key={i.id}>
                    <td>
                      {sourceNames[i.source]}
                      <br />
                      <span className="facts">
                        {i.property}
                        {i.label === "SYNTHETIC" && ", synthetic"}
                      </span>
                    </td>
                    <td>
                      {i.source !== "ga4_api" && ["published", "superseded", "withdrawn"].includes(i.state) ? (
                        <Link href={`${base}?import=${i.id}`}>{range(i.current_start, i.current_end)}</Link>
                      ) : (
                        range(i.current_start, i.current_end)
                      )}
                    </td>
                    <td>{i.revision}</td>
                    <td>
                      {i.state === "failed" ? (
                        <>
                          <Tag tone="bad">Refused</Tag>
                          <br />
                          {i.notes[0]}
                        </>
                      ) : i.state === "published" ? (
                        <>
                          <Tag tone="good">In use</Tag>
                          {canEdit && (
                            <Form
                              action={withdrawImport.bind(null, organization.id, i.id)}
                              submit="Withdraw"
                              quiet
                              confirm="Take this import out of use? Its rows and reviews stay readable. An earlier revision is used again if there is one."
                            />
                          )}
                        </>
                      ) : i.state === "withdrawn" ? (
                        <Tag>Withdrawn</Tag>
                      ) : i.state === "superseded" ? (
                        <Tag>Replaced</Tag>
                      ) : (
                        <Tag tone="note">Checking</Tag>
                      )}
                    </td>
                    <td>
                      <When at={i.created_at} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>No data is imported yet.</p>
        )}
      </section>
      <section>
        <h2>Background work</h2>
        {jobs.length ? (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Work</th>
                  <th>State</th>
                  <th>Started</th>
                  <th>
                    <span className="hidden">Change</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => (
                  <tr key={j.id}>
                    <td>{jobNames[j.kind] ?? j.kind}</td>
                    <td>
                      {words(j.status)}
                      {j.attempts > 1 && `, attempt ${j.attempts}`}
                      {j.error_message && (
                        <>
                          <br />
                          <span className="facts">
                            {j.error_message}
                            {j.status === "queued" && (
                              <>
                                {" "}
                                Next try: <When at={j.run_after} />
                              </>
                            )}
                          </span>
                        </>
                      )}
                    </td>
                    <td>
                      <When at={j.created_at} />
                    </td>
                    <td>
                      {canEdit && j.status === "queued" && (
                        <Form action={controlJob.bind(null, organization.id, j.id, "cancel")} submit="Cancel" quiet />
                      )}
                      {canEdit && j.status === "failed" && ["google_sync", "google_properties", "inspect_snapshot"].includes(j.kind) && (
                        <Form action={controlJob.bind(null, organization.id, j.id, "retry")} submit="Try again" quiet />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>Nothing has run yet.</p>
        )}
      </section>
    </main>
  );
}
