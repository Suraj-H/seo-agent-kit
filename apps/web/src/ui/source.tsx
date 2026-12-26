import type { ImportRow } from "@/server/ops/imports";
import { day, range, Tag } from "./bits";
export const sourceNames = { gsc_csv: "Search Console upload", gsc_api: "Search Console sync", ga4_api: "Google Analytics sync" } as const;
export function Source({ source }: { source: ImportRow }) {
  const age = Math.floor((Date.now() - Date.parse(source.current_end)) / 86_400_000);
  return (
    <div className="stack" style={{ gap: ".5rem" }}>
      <p>
        <strong>{range(source.current_start, source.current_end)}</strong> compared with {range(source.previous_start, source.previous_end)}
      </p>
      <div className="row" style={{ gap: ".5rem" }}>
        {source.label === "SYNTHETIC" && <Tag tone="note">Synthetic data</Tag>}
        <Tag>{source.coverage === "partial" ? "Partial coverage" : "Complete coverage"}</Tag>
        {age > 21 && <Tag tone="note">Last day is {age} days old</Tag>}
        {source.state === "superseded" && <Tag tone="note">Replaced by a newer revision</Tag>}
        {source.state === "withdrawn" && <Tag tone="bad">Withdrawn, do not use</Tag>}
      </div>
      <details>
        <summary>Source details</summary>
        <dl>
          <dt>Source</dt>
          <dd>
            {sourceNames[source.source]}, revision {source.revision}
          </dd>
          <dt>Property</dt>
          <dd>{source.property}</dd>
          <dt>Filters</dt>
          <dd>{source.filters}</dd>
          <dt>Reporting time zone</dt>
          <dd>{source.time_zone}</dd>
          <dt>Exported</dt>
          <dd>{day(source.exported_on)}</dd>
          <dt>Source label</dt>
          <dd>{source.source_revision}</dd>
          {source.notes.map((n) => (
            <div key={n} style={{ display: "contents" }}>
              <dt>Note</dt>
              <dd>{n}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
