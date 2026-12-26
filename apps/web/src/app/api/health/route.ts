import { pool } from "@/server/db";
export async function GET() {
  try {
    await Promise.all([pool("app").query("select 1"), pool("auth").query("select 1")]);
    return Response.json({ status: "ok" });
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503 });
  }
}
