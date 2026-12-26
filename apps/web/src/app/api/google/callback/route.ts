import { redirect } from "next/navigation";
import { currentUser } from "@/server/auth";
import { toAppError } from "@/server/errors";
import { finishConnect } from "@/server/ops/google";

export async function GET(request: Request) {
  const user = await currentUser();
  if (!user) redirect("/sign-in");
  let target: string;
  try {
    const { org, project } = await finishConnect(user, new URL(request.url).searchParams);
    target = `/o/${org}/p/${project}/sources`;
  } catch (error) {
    // Only a fixed code goes in the address. The page owns the wording.
    const kind = toAppError(error)?.kind ?? "unavailable";
    console.error(JSON.stringify({ level: "warn", event: "google_connect_failed", kind }));
    target = `/?google=${kind}`;
  }
  redirect(target);
}
