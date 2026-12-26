import { people, usage } from "@/server/ops/workspace";
import { orgPage } from "@/server/page";
import { day, Field, number, When, words } from "@/ui/bits";
import { Form } from "@/ui/form";
import { Tabs } from "@/ui/tabs";
import { Top } from "@/ui/top";
import { changeMember, deleteOrganization, invite, revokeInvitation } from "../../../actions";
export const metadata = { title: "People and usage" };

export default async function Page({ params }: { params: Promise<{ org: string }> }) {
  const { user, organizations, organization, t, isOwner } = await orgPage(params);
  const [{ members, invitations, audit }, { plan, meters }] = await Promise.all([people(t), usage(t)]);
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
        <h1>People and usage</h1>
        <section>
          <h2>Members</h2>
          <p className="facts">Owners manage people, connections and deletion. Editors import and review. Viewers read.</p>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Email address</th>
                  <th>Role</th>
                  {isOwner && <th>Change</th>}
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.user_id}>
                    <td className="url">{m.email}</td>
                    <td>{words(m.role)}</td>
                    {isOwner && (
                      <td>
                        <Form action={changeMember.bind(null, organization.id, m.user_id)} submit="Save" quiet className="row">
                          <label>
                            <span className="hidden">New role for {m.email}</span>
                            <select name="role" defaultValue={m.role}>
                              <option value="owner">Owner</option>
                              <option value="editor">Editor</option>
                              <option value="viewer">Viewer</option>
                              <option value="removed">Remove from organisation</option>
                            </select>
                          </label>
                        </Form>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        {isOwner && (
          <section>
            <h2>Invite someone</h2>
            {invitations.map((i) => (
              <div className="row" key={i.id}>
                <span>
                  {i.email}, {i.role}, valid until {day(i.expires_at.toISOString().slice(0, 10))}
                </span>
                <Form action={revokeInvitation.bind(null, organization.id, i.id)} submit="Cancel invitation" quiet />
              </div>
            ))}
            <Form action={invite.bind(null, organization.id)} submit="Send invitation">
              <Field label="Email address">
                <input name="email" type="email" required />
              </Field>
              <Field label="Role">
                <select name="role" defaultValue="editor">
                  <option value="editor">Editor</option>
                  <option value="viewer">Viewer</option>
                </select>
              </Field>
            </Form>
          </section>
        )}
        <section>
          <h2>Usage this month</h2>
          <p>Plan: {plan}</p>
          <dl>
            {meters.map((m) =>
              m.meter === "observations" ? (
                <div key={m.meter} style={{ display: "contents" }}>
                  <dt>AI observations</dt>
                  <dd>
                    {number(m.used)} of {number(m.allowed)}
                  </dd>
                </div>
              ) : (
                <div key={m.meter} style={{ display: "contents" }}>
                  <dt>Paid provider calls</dt>
                  <dd>
                    ${(m.used / 1e6).toFixed(2)} of ${(m.allowed / 1e6).toFixed(2)}
                  </dd>
                </div>
              ),
            )}
          </dl>
        </section>
        {isOwner && (
          <section>
            <h2>Recent activity</h2>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Person</th>
                    <th>Action</th>
                    <th>Item</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <When at={a.at} />
                      </td>
                      <td className="url">{a.actor}</td>
                      <td>{words(a.action.replace(".", ": "))}</td>
                      <td className="url">{a.resource}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {isOwner && (
          <section>
            <h2>Delete the organisation</h2>
            <p>
              Delete its projects first. This removes the organisation, its members, its usage record and its activity list for everyone. It
              cannot be undone.
            </p>
            <Form
              action={deleteOrganization.bind(null, organization.id)}
              submit="Delete organisation"
              danger
              confirm="Delete this organisation for everyone?"
            >
              <Field label={`Type ${organization.name} to confirm`}>
                <input name="name" autoComplete="off" required />
              </Field>
            </Form>
          </section>
        )}
      </main>
    </>
  );
}
