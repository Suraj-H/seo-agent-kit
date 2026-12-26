// Pilot helper, not part of the product: writes the end dates file for indiarunning.com's event pages.
// It takes the pages from the newest Search Console import in the local database, and the dates from the site's own
// public event data. It only reads. An event whose date cannot be read is left out, so the app shows it as unknown.
// Usage: pnpm tsx scripts/indiarunning-dates.ts, then upload .local/indiarunning-dates.csv under Sources.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { databaseUrl, localDir, withClient } from "./config";

const api = "https://ir-backend.indiarunning.com/ir/events";
const { rows } = await withClient(databaseUrl("postgres", "sak_google"), (c) =>
  c.query(`select distinct f.page from app.page_facts f where f.page like 'https://www.indiarunning.com/events/%' and f.import_id =
    (select id from app.imports where source = 'gsc_api' and state = 'published' order by current_end desc, id desc limit 1)`),
);
const bySlug = new Map<string, string[]>();
for (const { page } of rows as { page: string }[]) {
  const slug = new URL(page).pathname.split("/")[2];
  if (slug) bySlug.set(slug, [...(bySlug.get(slug) ?? []), page]);
}
const read = async (path: string) => {
  const response = await fetch(`${api}/${path}`, { signal: AbortSignal.timeout(20_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`status ${response.status}`);
  const body = await response.json();
  return (body.data ?? body) as Record<string, unknown>;
};
const india = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });
const lines: string[] = [];
const missing: string[] = [];
const todo = [...bySlug];
await Promise.all(
  Array.from({ length: 3 }, async () => {
    for (let next = todo.shift(); next; next = todo.shift()) {
      const [slug, pages] = next;
      try {
        const found = await read(`by-slug/${slug}`);
        const event = found && (await read(String(found.id)));
        // The slug is checked again, because a date from another event would hide a page that needs work.
        const times = event?.slug === decodeURIComponent(slug) ? [event.eventDate, event.eventEndDate] : [];
        const last = Math.max(...times.flatMap((v) => (typeof v === "string" ? [Date.parse(v)] : [])));
        if (!Number.isFinite(last)) missing.push(`${slug}: no event or date`);
        else for (const page of pages) lines.push(`"${page.replaceAll('"', '""')}",${india.format(last)}`);
      } catch (error) {
        missing.push(`${slug}: ${(error as Error).message}`);
      }
    }
  }),
);
const file = join(localDir, "indiarunning-dates.csv");
writeFileSync(file, `page,ends_on\n${lines.sort().join("\n")}\n`, { mode: 0o600 });
console.log(`${bySlug.size} events on ${rows.length} pages. ${lines.length} pages have a date. ${missing.length} events do not:`);
for (const m of missing.sort()) console.log(`  ${m}`);
console.log(`Written to ${file}`);
