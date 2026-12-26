import { pageUser } from "@/server/auth";
import { listOrganizations } from "@/server/ops/workspace";
import { Field } from "@/ui/bits";
import { Form } from "@/ui/form";
import { Top } from "@/ui/top";
import { deleteAccount } from "../actions";
export const metadata = { title: "Your account" };
export default async function Page() {
  const user = await pageUser();
  return (
    <>
      <Top email={user.email} organizations={await listOrganizations(user)} />
      <main id="content">
        <h1>Your account</h1>
        <dl>
          <dt>Name</dt>
          <dd>{user.name}</dd>
          <dt>Email address</dt>
          <dd>{user.email}</dd>
        </dl>
        <section>
          <h2>Delete your account</h2>
          <p>
            This removes your sign-in and your memberships. Reviews you wrote stay with their organisation, without your email address.
            Google connections that you made are disconnected. If you are the only owner of an organisation, make someone else an owner
            first, or delete the organisation under “People and usage”.
          </p>
          <Form action={deleteAccount} submit="Delete account" danger confirm="Delete your account? This cannot be undone.">
            <Field label="Your email address">
              <input name="email" type="email" autoComplete="off" required />
            </Field>
            <Field label="Your password">
              <input name="password" type="password" autoComplete="current-password" required />
            </Field>
          </Form>
        </section>
      </main>
    </>
  );
}
