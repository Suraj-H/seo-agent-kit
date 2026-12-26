import { Forgot } from "@/ui/auth-forms";
export const metadata = { title: "Reset your password" };
export default function Page() {
  return (
    <main id="content" className="narrow">
      <h1>Reset your password</h1>
      <Forgot />
    </main>
  );
}
