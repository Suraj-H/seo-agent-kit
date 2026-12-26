import Link from "next/link";
export default function NotFound() {
  return (
    <main id="content" className="narrow">
      <h1>This page was not found</h1>
      <p>It may have been removed, or your account may not have access to it.</p>
      <p>
        <Link href="/">Go to your organisations</Link>
      </p>
    </main>
  );
}
