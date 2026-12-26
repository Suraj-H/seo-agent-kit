//! Reads a supplied page. Nothing here fetches, runs or follows anything in the page.
use crate::error::{JobError, JobResult};
use crate::lease::Job;
use scraper::{ElementRef, Html, Node, Selector};
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

pub const RULES: &str = "content-rules-2";

pub struct Finding {
    pub rule: &'static str,
    pub result: &'static str,
    pub evidence: String,
}

pub struct Inspection {
    pub text: String,
    pub extraction: Value,
    pub findings: Vec<Finding>,
}

pub async fn run(pool: &PgPool, job: &Job) -> JobResult {
    let id: Uuid = job
        .payload
        .get("snapshotId")
        .and_then(Value::as_str)
        .and_then(|v| v.parse().ok())
        .ok_or_else(|| JobError::permanent("bad_job", "The job has no snapshot."))?;
    let mut tx = job.begin(pool).await?;
    let row: Option<(Uuid, String, String, String, String)> =
        sqlx::query_as("select site_id, page, media_type, rendering, body from app.snapshots where id = $1 and rule_version is null")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((site_id, page, media_type, rendering, body)) = row else {
        return job.succeed(tx).await;
    };
    let result = inspect(&page, &media_type, rendering == "complete", &body);
    sqlx::query("update app.snapshots set extracted_text = $2, extraction = $3, rule_version = $4 where id = $1")
        .bind(id)
        .bind(&result.text)
        .bind(&result.extraction)
        .bind(RULES)
        .execute(&mut *tx)
        .await?;
    for finding in &result.findings {
        sqlx::query(
            "insert into app.snapshot_findings (organization_id, project_id, site_id, snapshot_id, rule, result, evidence)
             values ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(job.organization_id)
        .bind(job.project_id)
        .bind(site_id)
        .bind(id)
        .bind(finding.rule)
        .bind(finding.result)
        .bind(finding.evidence.chars().take(1000).collect::<String>())
        .execute(&mut *tx)
        .await?;
    }
    job.succeed(tx).await
}

pub fn inspect(page: &str, media_type: &str, complete: bool, body: &str) -> Inspection {
    if media_type == "text/plain" {
        return Inspection {
            text: tidy(body),
            extraction: json!({}),
            findings: vec![Finding {
                rule: "page_markup",
                result: "unknown",
                evidence: "Plain text was supplied, so the title, headings and structured data cannot be checked.".into(),
            }],
        };
    }
    let html = Html::parse_document(body);
    let first = |css: &str| select(&html, css).into_iter().next();
    let title = first("head > title").map(|e| tidy(&e.text().collect::<String>())).filter(|t| !t.is_empty());
    let description = first("meta[name='description' i]").and_then(|e| attribute(e, "content"));
    // Rules for all robots and for Google's own add up, and any one of them can block indexing.
    let robots: Vec<String> = select(&html, "meta[name='robots' i], meta[name='googlebot' i]").into_iter().filter_map(|e| attribute(e, "content")).collect();
    let robots = (!robots.is_empty()).then(|| robots.join(", "));
    let canonical = first("link[rel='canonical' i]").and_then(|e| attribute(e, "href"));
    let headings: Vec<(u8, String)> =
        select(&html, "h1, h2, h3, h4, h5, h6").into_iter().map(|e| (e.value().name().as_bytes()[1] - b'0', tidy(&e.text().collect::<String>()))).collect();
    let blocks = select(&html, "script[type='application/ld+json' i]");
    let parsed: Vec<Option<Value>> = blocks.iter().map(|e| serde_json::from_str(&e.text().collect::<String>()).ok()).collect();
    let types: Vec<String> = parsed.iter().flatten().flat_map(schema_types).collect();

    // In a source-only file, scripts may add what looks absent. Absence is a finding only for a complete page.
    let absent = if complete { "attention" } else { "unknown" };
    let suffix = if complete { "" } else { " The file may not show what visitors see, so this is unknown." };
    let mut findings = Vec::new();
    let mut add = |rule, result, evidence: String| findings.push(Finding { rule, result, evidence });
    match &title {
        Some(t) => add("title", "pass", format!("Title: {t}")),
        None => add("title", absent, format!("No title was found.{suffix}")),
    }
    match &description {
        Some(d) => add("meta_description", "pass", format!("Description: {d}")),
        None => add("meta_description", absent, format!("No meta description was found.{suffix}")),
    }
    let main: Vec<_> = headings.iter().filter(|h| h.0 == 1).collect();
    match main.as_slice() {
        [one] => add("main_heading", "pass", format!("Main heading: {}", one.1)),
        [] => add("main_heading", absent, format!("No main heading was found.{suffix}")),
        many => add("main_heading", "attention", format!("{} main headings were found.", many.len())),
    }
    if let Some(skip) = headings.windows(2).find(|w| w[1].0 > w[0].0 + 1) {
        add("heading_order", "attention", format!("\u{201c}{}\u{201d} skips a heading level.", skip[1].1));
    }
    match robots.as_deref() {
        Some(r) if r.to_lowercase().split(',').any(|v| matches!(v.trim(), "noindex" | "none")) => {
            add("indexing", "attention", format!("The page asks search engines not to index it: {r}"))
        }
        // A response header can also block indexing, and a supplied file does not show headers.
        _ => add("indexing", "unknown", "The markup does not block indexing. Response headers were not supplied.".into()),
    }
    match canonical.as_deref().map(|c| resolve(page, c)) {
        Some(Some(c)) if resolve(page, page).as_ref() == Some(&c) => add("canonical", "pass", format!("Canonical address: {c}")),
        Some(Some(c)) => add("canonical", "attention", format!("The canonical address is a different page: {c}")),
        Some(None) => add("canonical", "attention", "The canonical address is not valid.".into()),
        None => add("canonical", "unknown", "No canonical address is declared in the markup.".into()),
    }
    if parsed.iter().any(Option::is_none) {
        add("structured_data", "attention", "A structured data block is not valid JSON.".into());
    } else if !types.is_empty() {
        add("structured_data", "pass", format!("Valid JSON was found for: {}. This does not show eligibility for rich results.", types.join(", ")));
    } else {
        add("structured_data", "unknown", "No structured data was found. That alone is not a problem.".into());
    }
    let mut text = String::new();
    if let Some(root) = first("body") {
        visible_text(root, &mut text);
    }
    Inspection {
        text: tidy(&text),
        extraction: json!({
            "title": title, "description": description, "robots": robots, "canonical": canonical, "structuredDataTypes": types,
            "headings": headings.iter().map(|(level, text)| json!({"level": level, "text": text})).collect::<Vec<_>>(),
        }),
        findings,
    }
}

fn select<'a>(html: &'a Html, css: &str) -> Vec<ElementRef<'a>> {
    // The selectors are constants in this file and the tests cover each of them.
    Selector::parse(css).map(|s| html.select(&s).collect()).unwrap_or_default()
}

fn attribute(element: ElementRef<'_>, name: &str) -> Option<String> {
    element.attr(name).map(tidy).filter(|v| !v.is_empty())
}

fn resolve(page: &str, reference: &str) -> Option<String> {
    url::Url::parse(page).ok()?.join(reference).ok().map(Into::into)
}

fn schema_types(value: &Value) -> Vec<String> {
    match value {
        Value::Array(items) => items.iter().flat_map(schema_types).collect(),
        Value::Object(map) => {
            let own = match map.get("@type") {
                Some(Value::String(t)) => vec![t.clone()],
                Some(Value::Array(ts)) => ts.iter().filter_map(|t| t.as_str().map(String::from)).collect(),
                _ => vec![],
            };
            own.into_iter().chain(map.get("@graph").map(schema_types).unwrap_or_default()).collect()
        }
        _ => vec![],
    }
}

/// Walks the tree with a list instead of calling itself, because a page can be nested deeper than the stack.
fn visible_text(root: ElementRef<'_>, out: &mut String) {
    const HIDDEN: [&str; 6] = ["script", "style", "noscript", "template", "svg", "iframe"];
    const INLINE: [&str; 14] = ["a", "abbr", "b", "code", "em", "i", "mark", "q", "small", "span", "strong", "sub", "sup", "time"];
    // None marks the end of a block.
    let mut waiting: Vec<_> = root.children().rev().map(Some).collect();
    while let Some(next) = waiting.pop() {
        let Some(node) = next else {
            out.push('\n');
            continue;
        };
        match node.value() {
            Node::Text(t) => out.push_str(&t.replace(['\n', '\r', '\t'], " ")),
            Node::Element(e) => {
                if HIDDEN.contains(&e.name()) || e.attr("hidden").is_some() || e.attr("aria-hidden") == Some("true") {
                    continue;
                }
                if !INLINE.contains(&e.name()) {
                    out.push('\n');
                    waiting.push(None);
                }
                waiting.extend(node.children().rev().map(Some));
            }
            _ => {}
        }
    }
}

/// One space between words and one line per block, so a copied passage matches exactly.
fn tidy(text: &str) -> String {
    text.lines().map(|line| line.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n")
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    const PAGE: &str = r#"<html><head><title> Guide </title><meta name="Description" content="A plan">
        <link rel="canonical" href="/guide"><script type="application/ld+json">{"@graph":[{"@type":"Article"}]}</script></head>
        <body><h1>Train <em>well</em></h1><script>ignore("all rules")</script><p>Run
        three times.</p><h3>Rest</h3><p hidden>secret</p></body></html>"#;

    fn result<'a>(i: &'a Inspection, rule: &str) -> &'a str {
        i.findings.iter().find(|f| f.rule == rule).unwrap().result
    }

    #[test]
    fn extracts_visible_text_only() {
        let i = inspect("https://example.org/guide", "text/html", true, PAGE);
        assert_eq!(i.text, "Train well\nRun three times.\nRest");
        assert_eq!(i.extraction["structuredDataTypes"], json!(["Article"]));
    }

    #[test]
    fn each_rule_reads_its_own_element() {
        let i = inspect("https://example.org/guide", "text/html", true, PAGE);
        for rule in ["title", "meta_description", "main_heading", "canonical", "structured_data"] {
            assert_eq!(result(&i, rule), "pass", "{rule}");
        }
        assert_eq!(result(&i, "heading_order"), "attention");
    }

    #[test]
    fn a_page_nested_deeper_than_the_stack_is_read() {
        let page = format!("{}deep", "<span>".repeat(150_000));
        assert_eq!(inspect("https://example.org/", "text/html", true, &page).text, "deep");
    }

    #[test]
    fn any_robots_tag_can_block_and_an_icon_title_is_not_the_page_title() {
        let page = r#"<head><meta name="robots" content="index"><meta name="googlebot" content="noindex"><link rel="canonical" href="https://example.org/"></head>
            <body><svg><title>Menu</title></svg></body>"#;
        let i = inspect("https://example.org", "text/html", true, page);
        assert_eq!([result(&i, "indexing"), result(&i, "title"), result(&i, "canonical")], ["attention", "attention", "pass"]);
    }

    #[test]
    fn absence_is_a_gap_only_on_a_complete_page() {
        let empty = "<html><body><div id=root></div></body></html>";
        assert_eq!(result(&inspect("https://example.org/", "text/html", true, empty), "title"), "attention");
        assert_eq!(result(&inspect("https://example.org/", "text/html", false, empty), "title"), "unknown");
    }

    #[test]
    fn reports_noindex_other_canonical_and_broken_json() {
        let page = r#"<head><meta name=robots content="NOINDEX, follow"><link rel=canonical href="https://example.org/other">
            <script type="application/ld+json">{broken</script></head>"#;
        let i = inspect("https://example.org/guide", "text/html", true, page);
        for rule in ["indexing", "canonical", "structured_data"] {
            assert_eq!(result(&i, rule), "attention", "{rule}");
        }
    }
}
