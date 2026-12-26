"use client";
import { createAuthClient } from "better-auth/react";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { Field } from "./bits";

const client = createAuthClient();
type Reply = { error: { message?: string; status: number; code?: string } | null };

function useSend(send: (data: Record<string, string>) => Promise<Reply>, done: string | (() => void)) {
  const [state, setState] = useState<{ pending: boolean; error?: string; done?: string }>({ pending: false });
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    setState({ pending: true });
    const { error } = await send(data).catch((): Reply => ({ error: { status: 0 } }));
    if (error) {
      const message =
        error.status === 429
          ? "Too many attempts. Wait one minute and try again."
          : error.code === "EMAIL_NOT_VERIFIED"
            ? "Verify your email address first. We sent you a new link."
            : error.code === "LINK_NOT_SENT"
              ? "Verify your email address first. A new link could not be sent. Try again in a minute."
              : error.status === 401
                ? "The email address or password is not correct."
                : error.status === 0 || error.status >= 500
                  ? "The server did not answer. Try again."
                  : (error.message ?? "Check the form and try again.");
      setState({ pending: false, error: message });
    } else if (typeof done === "string") setState({ pending: false, done });
    else done();
  };
  return { state, onSubmit };
}
const Shell = ({ form, submit, children }: { form: ReturnType<typeof useSend>; submit: string; children: React.ReactNode }) =>
  form.state.done ? (
    <p role="status">{form.state.done}</p>
  ) : (
    // A click before the script has loaded submits the form itself. As a GET it would put the password in the address.
    <form className="stack" method="post" onSubmit={form.onSubmit}>
      {children}
      {form.state.error && (
        <p role="alert" className="bad">
          {form.state.error}
        </p>
      )}
      <div>
        <button type="submit" disabled={form.state.pending}>
          {form.state.pending ? "Working…" : submit}
        </button>
      </div>
    </form>
  );
const Email = () => (
  <Field label="Email address">
    <input name="email" type="email" autoComplete="email" required />
  </Field>
);
const NewPassword = () => (
  <Field label="Password" hint="Use at least 12 characters.">
    <input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required />
  </Field>
);

export function SignIn({ next }: { next: string }) {
  const form = useSend(
    async ({ email = "", password = "" }) => {
      const reply = await client.signIn.email({ email, password });
      if (reply.error?.code !== "EMAIL_NOT_VERIFIED") return reply;
      const callbackURL = `/sign-in?verified=1&next=${encodeURIComponent(next)}`;
      const sent = await client.sendVerificationEmail({ email, callbackURL });
      return sent.error ? { error: { status: sent.error.status, code: "LINK_NOT_SENT" } } : reply;
    },
    () => window.location.assign(next),
  );
  return (
    <>
      <Shell form={form} submit="Sign in">
        <Email />
        <Field label="Password">
          <input name="password" type="password" autoComplete="current-password" required />
        </Field>
      </Shell>
      <p>
        <Link href="/forgot-password">Reset your password</Link>
      </p>
      <p>
        New here? <Link href={`/sign-up?next=${encodeURIComponent(next)}`}>Create an account</Link>
      </p>
    </>
  );
}
export function SignUp({ next }: { next: string }) {
  const form = useSend(
    ({ name = "", email = "", password = "" }) =>
      client.signUp.email({ name, email, password, callbackURL: `/sign-in?verified=1&next=${encodeURIComponent(next)}` }),
    "Check your email. Open the link in it to verify your address, then sign in.",
  );
  return (
    <>
      <Shell form={form} submit="Create account">
        <Field label="Your name">
          <input name="name" autoComplete="name" required maxLength={200} />
        </Field>
        <Email />
        <NewPassword />
      </Shell>
      <p>
        Already have an account? <Link href={`/sign-in?next=${encodeURIComponent(next)}`}>Sign in</Link>
      </p>
    </>
  );
}
export function Forgot() {
  return (
    <Shell
      form={useSend(
        ({ email = "" }) => client.requestPasswordReset({ email, redirectTo: "/reset-password" }),
        "If this address has an account, a reset link is on its way.",
      )}
      submit="Send reset link"
    >
      <Email />
    </Shell>
  );
}
export function Reset({ token }: { token: string }) {
  return (
    <Shell
      form={useSend(
        ({ password = "" }) => client.resetPassword({ newPassword: password, token }),
        () => window.location.assign("/sign-in?reset=1"),
      )}
      submit="Save new password"
    >
      <NewPassword />
    </Shell>
  );
}
export function SignOut() {
  const [failed, setFailed] = useState(false);
  return (
    <>
      <button
        type="button"
        className="quiet"
        onClick={async () => {
          const { error } = await client.signOut().catch((): Reply => ({ error: { status: 0 } }));
          if (error) setFailed(true);
          else window.location.assign("/sign-in");
        }}
      >
        Sign out
      </button>
      {failed && (
        <span role="alert" className="bad">
          You are still signed in. Try again.
        </span>
      )}
    </>
  );
}
