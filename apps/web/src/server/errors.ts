export type ErrorKind = "unauthenticated" | "forbidden" | "not_found" | "invalid" | "conflict" | "limit" | "unavailable";

/** An expected problem. The message is safe to show to the user. */
export class AppError extends Error {
  constructor(
    readonly kind: ErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

const known: Record<string, [ErrorKind, string]> = {
  "42501": ["forbidden", "You do not have permission to do this."],
  P0002: ["not_found", "This item was not found."],
  "23503": ["not_found", "This item was not found."],
  "23505": ["conflict", "This already exists, or someone else changed it first. Reload the page and try again."],
  "23514": ["invalid", "Some values are missing or not allowed together. Check the form and try again."],
  "22P02": ["not_found", "This item was not found."],
  "57014": ["unavailable", "This took too long. Try again."],
  SAK01: ["not_found", "This invitation is not valid for your account. It may have expired or already been used."],
  SAK02: ["conflict", "An organisation needs at least one owner."],
  SAK03: ["conflict", "This job can no longer be changed."],
  SAK05: ["conflict", "This event was already received with different content."],
  SAK06: ["limit", "Your plan's limit is reached."],
  SAK07: ["conflict", "Only the latest approved version can be recorded as published."],
  SAK08: [
    "invalid",
    "Choose a follow-up import whose current window starts after the publication date. A window of the same length and source must end before that date.",
  ],
  SAK09: ["conflict", "The connection changed while you were connecting. Try again."],
  SAK10: ["invalid", "The snapshot belongs to a different page."],
  SAK11: ["invalid", "The passage was not found word for word in the snapshot. Copy it from the snapshot text."],
  SAK12: ["invalid", "Choose “Missing” only when the snapshot shows the complete page. Use “Unknown” for this one."],
  SAK13: ["conflict", "The project is archived."],
  SAK14: ["forbidden", "This provider mode is not approved for use."],
  SAK15: ["conflict", "Delete the organisation's projects first, and wait until they are gone."],
  "40P01": ["unavailable", "Someone else was saving at the same moment. Try again."],
};

export function toAppError(error: unknown): AppError | null {
  if (error instanceof AppError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  const match = typeof code === "string" ? known[code] : undefined;
  return match ? new AppError(match[0], match[1]) : null;
}
