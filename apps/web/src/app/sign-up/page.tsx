import { nextPath } from "@/shared/next-path";
import { SignUp } from "@/ui/auth-forms";
export const metadata = { title: "Create an account" };
export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  return (
    <main id="content" className="narrow">
      <h1>Create an account</h1>
      <p>Decide which page to change, record why, and check later if it helped.</p>
      <SignUp next={nextPath((await searchParams).next)} />
    </main>
  );
}
