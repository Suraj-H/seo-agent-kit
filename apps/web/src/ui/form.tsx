"use client";
import { useRouter } from "next/navigation";
import { type ReactNode, startTransition, useActionState, useEffect, useRef } from "react";

export type FormState = { ok: boolean; message: string; at: number } | null;
type Action = (state: FormState, data: FormData) => Promise<FormState>;

/** Keeps what the person typed when the server refuses it, and sends each submission with a repeat-safe key. */
export function Form({
  action,
  submit,
  children,
  quiet,
  danger,
  confirm,
  className,
  disabled,
}: {
  action: Action;
  submit: string;
  children?: ReactNode;
  quiet?: boolean;
  danger?: boolean;
  confirm?: string;
  className?: string;
  disabled?: boolean;
}) {
  const [state, send, pending] = useActionState(action, null);
  const key = useRef<string | null>(null);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!state?.ok) return;
    key.current = null;
    form.current?.reset();
  }, [state]);
  return (
    <form
      ref={form}
      method="post"
      className={className ?? (children ? "stack" : "inline")}
      onSubmit={(event) => {
        event.preventDefault();
        if (confirm && !window.confirm(confirm)) return;
        const data = new FormData(event.currentTarget);
        for (const input of event.currentTarget.querySelectorAll<HTMLInputElement>("input[type=datetime-local]")) {
          if (input.value) data.set(input.name, new Date(input.value).toISOString());
        }
        key.current ??= crypto.randomUUID();
        data.set("requestKey", key.current);
        startTransition(() => send(data));
      }}
    >
      {children}
      <div className="submit">
        <button type="submit" className={danger ? "danger" : quiet ? "quiet" : undefined} disabled={pending || disabled}>
          {pending ? "Working…" : submit}
        </button>
        {state && (
          <p role={state.ok ? "status" : "alert"} className={state.ok ? "good" : "bad"}>
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}

/** Reloads server data while background work is running. */
export function Refresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), 1500);
    return () => clearInterval(timer);
  }, [active, router]);
  return active ? (
    <p role="status" className="working">
      Work is in progress. This page updates by itself.
    </p>
  ) : null;
}

export function Go({ label, options, value }: { label: string; value: string; options: { href: string; name: string }[] }) {
  // A full page load drops every cached screen of the previous organisation.
  return (
    <label className="go">
      <span className="hidden">{label}</span>
      <select value={value} onChange={(e) => window.location.assign(e.target.value)}>
        {options.map((o) => (
          <option key={o.href} value={o.href}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
}
