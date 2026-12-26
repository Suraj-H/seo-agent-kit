import { projectPage } from "@/server/page";
import { Field } from "@/ui/bits";
import { Form } from "@/ui/form";
import { deleteProject, setArchived } from "../../../../../actions";
export const metadata = { title: "Project settings" };
export default async function Page({ params }: { params: Promise<{ org: string; project: string }> }) {
  const { project, base, isOwner, organization } = await projectPage(params);
  const bind = [organization.id, project.id] as const;
  return (
    <main id="content">
      <h1>Project settings</h1>
      <dl>
        <dt>Project</dt>
        <dd>{project.name}</dd>
        <dt>Site</dt>
        <dd>{project.origin}</dd>
      </dl>
      <section>
        <h2>How long data is kept</h2>
        <p>
          Uploaded files are removed after 90 days, but their rows stay. AI answer text is removed after 180 days, but its counts stay.
          Reports are kept for 180 days.
        </p>
      </section>
      {isOwner ? (
        <>
          <section>
            <h2>Export</h2>
            <p>Download the project’s data as one JSON file. Google access tokens and member identities are not in it.</p>
            <p>
              <a className="button quiet" href={`${base}/settings/export`}>
                Download project data
              </a>
            </p>
          </section>
          <section>
            <h2>{project.archived ? "Restore" : "Archive"}</h2>
            <p>{project.archived ? "Restoring lets new work start again." : "Archiving keeps everything readable and stops new work."}</p>
            <Form
              action={setArchived.bind(null, ...bind, !project.archived)}
              submit={project.archived ? "Restore project" : "Archive project"}
              quiet
            />
          </section>
          <section>
            <h2>Delete</h2>
            <p>This cancels waiting work and removes all of this project’s data and reports. It cannot be undone.</p>
            <Form action={deleteProject.bind(null, ...bind)} submit="Delete project" danger confirm="Delete this project and all its data?">
              <Field label={`Type ${project.name} to confirm`}>
                <input name="name" autoComplete="off" required />
              </Field>
            </Form>
          </section>
        </>
      ) : (
        <p>Only an owner can export, archive or delete a project.</p>
      )}
    </main>
  );
}
