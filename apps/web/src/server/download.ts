import "server-only";
import { describe } from "./act";
import { actionUser, type SignedIn } from "./auth";
import { toAppError } from "./errors";

/** Checks access at download time and always sends a file, never a page the browser would run. */
export async function download(
  run: (user: SignedIn) => Promise<{ name: string; type: "application/json" | "text/csv"; body: string }>,
): Promise<Response> {
  try {
    const file = await run(await actionUser());
    return new Response(file.body, {
      headers: {
        "content-type": `${file.type}; charset=utf-8`,
        "content-disposition": `attachment; filename="${file.name}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    const kind = toAppError(error)?.kind;
    return new Response(describe(error), {
      status: kind === "unauthenticated" ? 401 : kind === "forbidden" ? 403 : kind === "not_found" ? 404 : 500,
    });
  }
}
