import type { ReactNode } from "react";

export const number = (n: number) => n.toLocaleString("en-IN");
export const percent = (part: number, whole: number, digits = 1) =>
  whole ? `${((part / whole) * 100).toFixed(digits)}%` : "Not available";
export const words = (value: string) => {
  const s = value.replaceAll("_", " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const dayFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const day = (v: string) => dayFormat.format(new Date(`${v}T00:00:00Z`));
export const range = (a: string, b: string) => `${day(a)} to ${day(b)}`;
export const When = ({ at }: { at: Date | string }) => {
  const date = new Date(at);
  return (
    <time dateTime={date.toISOString()}>
      {dayFormat.format(date)}, {date.toISOString().slice(11, 16)} UTC
    </time>
  );
};
export function pathOf(page: string) {
  const url = new URL(page);
  return url.pathname + url.search;
}

export const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => (
  // biome-ignore lint/a11y/noLabelWithoutControl: the control is always passed as a child, inside the label.
  <label className="field">
    <span>{label}</span>
    {hint && <small>{hint}</small>}
    {children}
  </label>
);
export const Empty = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="empty">
    <h2>{title}</h2>
    {children}
  </div>
);
export const Tag = ({ tone, children }: { tone?: "good" | "bad" | "note"; children: ReactNode }) => (
  <span className={`tag ${tone ?? ""}`}>{children}</span>
);

type Counts = { clicks: number; impressions: number } | null;
/**
 * The two windows of one page as a pair of bars on the scale of the largest page in the list.
 * Unknown data is hatched, so it can never be read as zero. The text beside it carries the same facts.
 */
export function Pair({ previous, current, max }: { previous: Counts; current: Counts; max: number }) {
  const bar = (name: string, c: Counts, kind: string) => (
    <div className="pair-row">
      <span>{name}</span>
      <div className="track">
        {c ? (
          <i className={kind} style={{ width: `${max ? Math.max((c.clicks / max) * 100, c.clicks ? 1 : 0) : 0}%` }} />
        ) : (
          <i className="unknown" />
        )}
      </div>
      <b>{c ? number(c.clicks) : "Unknown"}</b>
    </div>
  );
  return (
    <div className="pair">
      {bar("Before", previous, "before")}
      {bar("Now", current, "now")}
    </div>
  );
}

export function Totals({ days, split }: { days: { day: string; scope: string; clicks: number; impressions: number }[]; split: string }) {
  const [width, height] = [760, 170];
  const overall = days.filter((d) => d.scope === "overall");
  const ai = days.filter((d) => d.scope === "generativeAi");
  const top = Math.max(1, ...overall.map((d) => d.clicks));
  const x = (d: string) =>
    40 +
    ((Date.parse(d) - Date.parse(overall[0]?.day ?? d)) /
      Math.max(1, Date.parse(overall.at(-1)?.day ?? d) - Date.parse(overall[0]?.day ?? d))) *
      (width - 50);
  const y = (v: number) => height - 24 - (v / top) * (height - 44);
  const line = (list: typeof days) => list.map((d, i) => `${i ? "L" : "M"}${x(d.day).toFixed(1)} ${y(d.clicks).toFixed(1)}`).join("");
  const sum = (list: typeof days, after: boolean, field: "clicks" | "impressions") =>
    list.filter((d) => d.day >= split === after).reduce((t, d) => t + d[field], 0);
  const rows = [
    ["Overall Google search", overall],
    ["Google AI features, a part of overall", ai],
  ] as const;
  return (
    <figure className="totals">
      <div className="chart">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Daily clicks for the whole property. The table below has the totals."
        >
          <rect className="window" x={x(split)} y={12} width={width - 10 - x(split)} height={height - 36} />
          <text x={34} y={y(top) + 4} textAnchor="end">
            {number(top)}
          </text>
          <text x={34} y={y(0) + 4} textAnchor="end">
            0
          </text>
          <line x1={40} x2={width - 10} y1={y(0)} y2={y(0)} />
          <path className="overall" d={line(overall)} />
          <path className="ai" d={line(ai)} />
          <text x={40} y={height - 6}>
            {overall[0] && day(overall[0].day)}
          </text>
          <text x={width - 10} y={height - 6} textAnchor="end">
            {overall.at(-1) && day(overall.at(-1)?.day ?? "")}
          </text>
        </svg>
      </div>
      <div className="scroll">
        <table>
          <caption>Property totals from their own Google request, in clicks and impressions per window</caption>
          <thead>
            <tr>
              <th>Scope</th>
              <th className="n">Clicks before</th>
              <th className="n">Clicks now</th>
              <th className="n">Impressions before</th>
              <th className="n">Impressions now</th>
              <th className="n">CTR before</th>
              <th className="n">CTR now</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, list], i) => (
              <tr key={name}>
                <th scope="row">
                  <span className={`key ${i ? "ai" : "overall"}`} />
                  {name}
                </th>
                {list.length ? (
                  <>
                    {(["clicks", "impressions"] as const).flatMap((f) =>
                      [false, true].map((after) => (
                        <td className="n" key={f + after}>
                          {number(sum(list, after, f))}
                        </td>
                      )),
                    )}
                    {[false, true].map((after) => (
                      <td className="n" key={String(after)}>
                        {percent(sum(list, after, "clicks"), sum(list, after, "impressions"))}
                      </td>
                    ))}
                  </>
                ) : (
                  <td colSpan={6}>Not reported for these dates</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}
