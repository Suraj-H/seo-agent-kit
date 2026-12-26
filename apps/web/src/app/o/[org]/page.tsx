import Link from "next/link";
import { listProjects } from "@/server/ops/workspace";
import { orgPage } from "@/server/page";
import { Empty, Field, Tag } from "@/ui/bits";
import { Form, Refresh } from "@/ui/form";
import { Tabs } from "@/ui/tabs";
import { Top } from "@/ui/top";
import { createProject, deleteProject } from "../../actions";

export default async function Page({ params }: { params: Promise<{ org: string }> }) {
  const { user, organizations, organization, t, isOwner } = await orgPage(params);
  const projects = await listProjects(t);
  const base = `/o/${organization.id}`;
  return (
    <>
      <Top email={user.email} organizations={organizations} current={organization.id} />
      <Tabs
        label="Organisation"
        items={[
          [base, "Projects"],
          [`${base}/settings`, "People and usage"],
        ]}
      />
      <main id="content">
        <h1>{organization.name}</h1>
        <Refresh active={projects.some((p) => p.deleting && !p.stuck)} />
        {projects.length ? (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Site</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {projects.map((p) => (
                  <tr key={p.id}>
                    <td>{p.deleting ? p.name : <Link href={`${base}/p/${p.id}`}>{p.name}</Link>}</td>
                    <td className="url">{p.origin}</td>
                    <td>
                      {p.stuck ? (
                        <>
                          <Tag tone="bad">Deletion stopped</Tag>
                          {isOwner && (
                            <Form action={deleteProject.bind(null, organization.id, p.id)} submit="Delete again" quiet>
                              <input type="hidden" name="name" value={p.name} />
                            </Form>
                          )}
                        </>
                      ) : p.deleting ? (
                        <Tag tone="bad">Being deleted</Tag>
                      ) : p.archived ? (
                        <Tag>Archived</Tag>
                      ) : (
                        <Tag tone="good">Active</Tag>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="No projects yet">
            <p>{isOwner ? "A project holds one site and its reviews. Add your first one below." : "Ask an owner to add a project."}</p>
          </Empty>
        )}
        {isOwner && (
          <section>
            <h2>Add a project</h2>
            <Form action={createProject.bind(null, organization.id)} submit="Add project">
              <Field label="Project name">
                <input name="name" required maxLength={200} />
              </Field>
              <Field label="Site address" hint="The exact start of your page addresses, such as https://www.example.com">
                <input name="origin" required maxLength={300} />
              </Field>
            </Form>
          </section>
        )}
      </main>
    </>
  );
}
