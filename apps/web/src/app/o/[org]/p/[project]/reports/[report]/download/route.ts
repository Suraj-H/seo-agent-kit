import { download } from "@/server/download";
import { getReport, reportCsv } from "@/server/ops/reports";
export async function GET(request: Request, { params }: { params: Promise<{ org: string; project: string; report: string }> }) {
  const { org, project, report } = await params;
  const csv = new URL(request.url).searchParams.get("format") === "csv";
  return download(async (user) => {
    const { body, id } = await getReport({ user, org }, project, report);
    return csv
      ? { name: `report-${id}.csv`, type: "text/csv", body: reportCsv(body) }
      : { name: `report-${id}.json`, type: "application/json", body: JSON.stringify(body, null, 2) };
  });
}
