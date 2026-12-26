import { download } from "@/server/download";
import { exportProject } from "@/server/ops/reports";
export async function GET(_: Request, { params }: { params: Promise<{ org: string; project: string }> }) {
  const { org, project } = await params;
  return download(async (user) => ({
    name: `project-${project}.json`,
    type: "application/json",
    body: JSON.stringify(await exportProject({ user, org }, project), null, 2),
  }));
}
