import Link from "next/link";
import type { Organization } from "@/server/ops/workspace";
import { SignOut } from "./auth-forms";
import { Go } from "./form";

export function Top({ email, organizations, current }: { email: string; organizations: Organization[]; current?: string }) {
  return (
    <header className="top">
      <Link href="/" className="brand">
        SEO Agent Kit
      </Link>
      {current && (
        <Go label="Organisation" value={`/o/${current}`} options={organizations.map((o) => ({ href: `/o/${o.id}`, name: o.name }))} />
      )}
      <div className="end">
        <Link href="/account">{email}</Link>
        <SignOut />
      </div>
    </header>
  );
}
