import Link from "next/link";
import { listImports } from "@/server/ops/imports";
import { listReports } from "@/server/ops/reports";
import { projectPage } from "@/server/page";
import { Field, range, When } from "@/ui/bits";
import { Form } from "@/ui/form";
import { createReport } from "../../../../../actions";
export const metadata = { title: "Reports" };
export default async function Page({ params }: { params: Promise<{ org: string; project: string }> }) {
  const { t, project, base, canEdit, organization } = await projectPage(params);
  const [reports, imports] = await Promise.all([listReports(t, project.id), listImports(t, project.id)]);
  const ready = imports.filter((i) => i.source !== "ga4_api" && i.state === "published");
  return (
    <main id="content">
      <div className="head">
        <div>
          <h1>Reports</h1>
          <p className="lead">A report keeps the evidence as it was. Later data never changes it.</p>
        </div>
      </div>
      {reports.length ? (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Title</th>
                <th>Evidence as of</th>
                <th>Kept until</th>
              </tr>
            </thead>
            <tbody>
              {reports.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link href={`${base}/reports/${r.id}`}>{r.title}</Link>
                  </td>
                  <td>
                    <When at={r.cutoff} />
                  </td>
                  <td>
                    <When at={r.expires_at} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>No reports yet.</p>
      )}
      {canEdit &&
        (ready.length ? (
          <section>
            <h2>Create a report</h2>
            <Form action={createReport.bind(null, organization.id, project.id)} submit="Create report">
              <Field label="Title">
                <input name="title" required maxLength={200} />
              </Field>
              <Field label="Data">
                <select name="importId">
                  {ready.map((i) => (
                    <option key={i.id} value={i.id}>
                      {range(i.current_start, i.current_end)}, revision {i.revision}
                    </option>
                  ))}
                </select>
              </Field>
            </Form>
          </section>
        ) : (
          <p>
            Add page data under <Link href={`${base}/sources`}>Sources</Link> to create a report.
          </p>
        ))}
    </main>
  );
}
