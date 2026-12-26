import "server-only";
import { audit, one, type Tenant, tenant } from "../db";
import { AppError } from "../errors";

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 50_000;

/** Reads "page,ends_on" rows. One bad row refuses the file, so a mistake cannot quietly leave a page undated. */
export function parseDates(text: string, origin: string): { pages: string[]; days: string[] } {
  const [header, ...lines] = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (header?.trim() !== "page,ends_on") throw new AppError("invalid", "The first line must be: page,ends_on");
  const found = new Map<string, string>();
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue;
    const refuse = (why: string) => new AppError("invalid", `Line ${index + 2}: ${why}`);
    const [, cell = "", day = ""] = line.match(/^(.*),([^,]*)$/) ?? [];
    const page = /^".*"$/.test(cell) ? cell.slice(1, -1).replaceAll('""', '"') : cell;
    const time = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null;
    if (!time || Number.isNaN(time.getTime()) || time.toISOString().slice(0, 10) !== day)
      throw refuse("the end date must look like 2026-11-29.");
    if (!URL.canParse(page) || new URL(page).origin !== origin || page.length > 4000)
      throw refuse(`the page must be a full address on ${origin}.`);
    if (found.has(page)) throw refuse("this page is in the file twice.");
    found.set(page, day);
    if (found.size > MAX_ROWS) throw new AppError("invalid", "The file has more than 50,000 pages.");
  }
  return { pages: [...found.keys()], days: [...found.values()] };
}

/** Replaces the whole list, so a page that is not in the new file has no end date again. */
export const uploadDates = (t: Tenant, project: string, file: Buffer) =>
  tenant(t, async (db) => {
    // Without this a viewer's delete would match no rows and look like a success.
    if (!(await one<{ ok: boolean }>(db, "select app.can('editor') ok")).ok)
      throw new AppError("forbidden", "You do not have permission to do this.");
    if (file.length > MAX_BYTES) throw new AppError("invalid", "The file is larger than 5 MB.");
    const site = await one<{ id: string; origin: string }>(
      db,
      `select s.id, s.origin from app.sites s join app.projects p on p.id = s.project_id where s.project_id = $1 and p.archived_at is null order by s.created_at, s.id limit 1`,
      [project],
    );
    const { pages, days } = parseDates(file.toString("utf8"), site.origin);
    await db.query("select pg_advisory_xact_lock(hashtextextended($1, 3))", [site.id]);
    await db.query("delete from app.page_dates where site_id = $1", [site.id]);
    await db.query(
      `insert into app.page_dates (organization_id, project_id, site_id, page, ends_on)
       select $1, $2, $3, * from unnest($4::text[], $5::date[])`,
      [t.org, project, site.id, pages, days],
    );
    await audit(db, "page_dates.replace", site.id, project, { pages: pages.length });
    return pages.length;
  });

export const countDates = (t: Tenant, project: string) =>
  tenant(t, async (db) => (await one<{ n: number }>(db, "select count(*)::int n from app.page_dates where project_id = $1", [project])).n);
