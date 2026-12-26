import Link from "next/link";
import { Reset } from "@/ui/auth-forms";
export const metadata = { title: "Choose a new password" };
export default async function Page({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return (
    <main id="content" className="narrow">
      <h1>Choose a new password</h1>
      {token ? (
        <>
          <p>This signs out every other session.</p>
          <Reset token={token} />
        </>
      ) : (
        <p role="alert">
          This link is not valid. <Link href="/forgot-password">Request a new one</Link>.
        </p>
      )}
    </main>
  );
}
