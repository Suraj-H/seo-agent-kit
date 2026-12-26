import Link from "next/link";
import { currentUser } from "@/server/auth";
import { Form } from "@/ui/form";
import { acceptInvitation } from "../../actions";
export const metadata = { title: "Invitation" };
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const [{ token }, user] = [await params, await currentUser()];
  const next = encodeURIComponent(`/invite/${token}`);
  return (
    <main id="content" className="narrow">
      <h1>Join an organisation</h1>
      {user ? (
        <>
          <p>You are signed in as {user.email}. The invitation works only for the address it was sent to.</p>
          <Form action={acceptInvitation.bind(null, token)} submit="Accept invitation" />
        </>
      ) : (
        <>
          <p>Use the email address that received the invitation.</p>
          <p>
            <Link className="button" href={`/sign-in?next=${next}`}>
              Sign in
            </Link>
          </p>
          <p>
            <Link href={`/sign-up?next=${next}`}>Create an account</Link>
          </p>
        </>
      )}
    </main>
  );
}
