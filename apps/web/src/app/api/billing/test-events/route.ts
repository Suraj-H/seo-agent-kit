import { describe } from "@/server/act";
import { toAppError } from "@/server/errors";
import { receiveBillingEvent } from "@/server/ops/billing";

const status = { unauthenticated: 401, forbidden: 403, not_found: 404, invalid: 400, conflict: 409, limit: 429, unavailable: 503 } as const;
export async function POST(request: Request) {
  if (Number(request.headers.get("content-length") ?? 0) > 65_536) return Response.json({ error: "Too large" }, { status: 413 });
  try {
    return Response.json({
      result: await receiveBillingEvent(Buffer.from(await request.arrayBuffer()), request.headers.get("x-signature")),
    });
  } catch (error) {
    const known = toAppError(error);
    return Response.json({ error: describe(error) }, { status: known ? status[known.kind] : 400 });
  }
}
