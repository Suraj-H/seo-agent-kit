"use client";
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main id="content" className="narrow">
      <h1>This page could not load</h1>
      <p>Your saved work is safe. Try again in a moment.</p>
      {error.digest && <p className="facts">Reference: {error.digest}</p>}
      <button type="button" onClick={reset}>
        Try again
      </button>
    </main>
  );
}
