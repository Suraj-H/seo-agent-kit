import Link from "next/link";
import { getSnapshot } from "@/server/ops/content";
import { found, projectPage } from "@/server/page";
import { day, pathOf, Tag } from "@/ui/bits";
import { Refresh } from "@/ui/form";
export const metadata = { title: "Page snapshot" };
const rules: Record<string, string> = {
  title: "Title",
  meta_description: "Meta description",
  main_heading: "Main heading",
  heading_order: "Heading order",
  indexing: "Indexing",
  canonical: "Canonical address",
  structured_data: "Structured data",
  page_markup: "Page markup",
};
export default async function Page({ params }: { params: Promise<{ org: string; project: string; snapshot: string }> }) {
  const { t, project, base } = await projectPage(params);
  const { snapshot: s, findings } = await found(getSnapshot(t, project.id, (await params).snapshot));
  return (
    <main id="content">
      <div className="head">
        <div>
          <p>
            <Link href={`${base}/content`}>Content</Link>
          </p>
          <h1>{pathOf(s.page)}</h1>
          <p className="lead">
            Version {s.version}, saved {day(s.captured_on)}.{" "}
            {s.rendering === "complete" ? "Shows the complete page." : "May not show everything a visitor sees."}
          </p>
        </div>
      </div>
      <Refresh active={!s.rule_version && !s.failed} />
      {s.failed && <p className="notice">This file could not be read. Save the page again, for example as plain text.</p>}
      <section>
        <h2>Checks</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Check</th>
                <th>Result</th>
                <th>Evidence</th>
              </tr>
            </thead>
            <tbody>
              {findings.map((f) => (
                <tr key={f.rule}>
                  <th scope="row">{rules[f.rule] ?? f.rule}</th>
                  <td>
                    {f.result === "pass" ? (
                      <Tag tone="good">Found</Tag>
                    ) : f.result === "attention" ? (
                      <Tag tone="bad">Look at this</Tag>
                    ) : (
                      <Tag>Unknown</Tag>
                    )}
                  </td>
                  <td className="url">{f.evidence}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {s.rule_version && (
          <p className="facts">Rules: {s.rule_version}. These checks read the supplied file. They do not predict rankings.</p>
        )}
      </section>
      {s.extraction?.headings?.length ? (
        <section>
          <h2>Headings</h2>
          <ul>
            {s.extraction.headings.map((h, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: headings can repeat and a saved snapshot never changes order.
              <li key={`${i}-${h.text}`} style={{ marginLeft: `${(h.level - 1) * 1.25}rem` }}>
                {h.text || "Empty heading"} <span className="facts">level {h.level}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section>
        <h2>Saved page text</h2>
        <pre className="copy" style={{ maxHeight: "none" }}>
          {s.extracted_text}
        </pre>
      </section>
    </main>
  );
}
