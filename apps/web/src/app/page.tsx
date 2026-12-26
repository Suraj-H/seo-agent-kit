import Link from "next/link";
import { pageUser } from "@/server/auth";
import { listOrganizations } from "@/server/ops/workspace";
import { Field, words } from "@/ui/bits";
import { Form } from "@/ui/form";
import { Top } from "@/ui/top";
import { createOrganization } from "./actions";

const problems: Record<string, string> = {
  invalid: "The Google sign-in link has expired or was already used. Open Sources and connect again.",
  forbidden: "Google did not give the read-only and offline access this needs. Open Sources and connect again.",
  conflict: "The connection changed while you were connecting. Open Sources and try again.",
  unavailable: "Google did not complete the connection. Open Sources and connect again.",
};
export default async function Page({ searchParams }: { searchParams: Promise<{ google?: string }> }) {
  const user = await pageUser();
  const [organizations, { google }] = [await listOrganizations(user), await searchParams];
  return (
    <>
      <Top email={user.email} organizations={organizations} />
      <main id="content">
        {google && (
          <p role="alert" className="notice">
            {problems[google] ?? problems.unavailable}
          </p>
        )}
        <div className="cols">
          <section>
            <h1>Your organisations</h1>
            {organizations.length ? (
              <ul>
                {organizations.map((o) => (
                  <li key={o.id}>
                    <Link href={`/o/${o.id}`}>{o.name}</Link>, {words(o.role).toLowerCase()}
                  </li>
                ))}
              </ul>
            ) : (
              <p>You are not in an organisation yet. Create one, or open an invitation link from your email.</p>
            )}
          </section>
          <section>
            <h2>Create an organisation</h2>
            <Form action={createOrganization} submit="Create organisation">
              <Field label="Name">
                <input name="name" required maxLength={200} />
              </Field>
            </Form>
          </section>
        </div>
      </main>
    </>
  );
}
