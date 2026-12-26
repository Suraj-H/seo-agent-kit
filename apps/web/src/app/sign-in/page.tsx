import { nextPath } from "@/shared/next-path";
import { SignIn } from "@/ui/auth-forms";
export const metadata = { title: "Sign in" };
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  return (
    <main id="content" className="narrow">
      <h1>Sign in</h1>
      {q.error ? (
        <p role="alert" className="bad">
          This link has expired or was already used. Sign in to get a new one.
        </p>
      ) : q.verified ? (
        <p role="status" className="good">
          Your email address is verified. Sign in to continue.
        </p>
      ) : q.reset ? (
        <p role="status" className="good">
          Your new password is saved. Sign in with it.
        </p>
      ) : null}
      <SignIn next={nextPath(q.next)} />
    </main>
  );
}
