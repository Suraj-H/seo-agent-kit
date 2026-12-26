import "server-only";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { ZodError } from "zod";
import type { FormState } from "@/ui/form";
import { actionUser, type SignedIn } from "./auth";
import { toAppError } from "./errors";

/** Turns an expected problem into a message for the form. Anything else is logged with an id and stays private. */
export function describe(error: unknown): string {
  if (error instanceof ZodError) return error.issues[0]?.message ?? "Check the form and try again.";
  const known = toAppError(error);
  if (known) return known.message;
  const id = randomUUID();
  console.error(
    JSON.stringify({
      level: "error",
      id,
      name: (error as Error)?.name,
      code: (error as { code?: string })?.code,
      message: (error as Error)?.message,
    }),
  );
  return `Something went wrong. Try again. If it continues, report this reference: ${id}`;
}

export async function act(run: (user: SignedIn) => Promise<string>): Promise<FormState> {
  try {
    const message = await run(await actionUser());
    revalidatePath("/", "layout");
    return { ok: true, message, at: Date.now() };
  } catch (error) {
    unstable_rethrow(error);
    return { ok: false, message: describe(error), at: Date.now() };
  }
}
export const text = (data: FormData, name: string): string => {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
};
