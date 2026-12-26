//! Validates a normalised Search Console CSV and publishes it as one revision.
use crate::error::{JobError, JobResult};
use crate::lease::Job;
use chrono::NaiveDate;
use sqlx::{FromRow, PgPool, Postgres, Transaction};
use std::collections::HashSet;
use url::Url;
use uuid::Uuid;

/// Google started reporting the generative AI scope on this day.
pub const AI_REPORTING_START: NaiveDate = match NaiveDate::from_ymd_opt(2026, 5, 18) {
    Some(date) => date,
    None => NaiveDate::MIN,
};

#[derive(Debug, Clone, PartialEq)]
pub struct PageFact {
    pub period: &'static str,
    pub scope: &'static str,
    pub page: String,
    pub clicks: i64,
    pub impressions: i64,
    pub position: Option<f64>,
    pub source_row: i32,
}

#[derive(FromRow)]
struct Staged {
    site_id: Uuid,
    origin: String,
    previous_start: NaiveDate,
    current_start: NaiveDate,
    csv: Vec<u8>,
}

pub async fn run(pool: &PgPool, job: &Job) -> JobResult {
    let import_id: Uuid = job
        .payload
        .get("importId")
        .and_then(|v| v.as_str())
        .and_then(|v| v.parse().ok())
        .ok_or_else(|| JobError::permanent("bad_job", "The job has no import."))?;
    let mut tx = job.begin(pool).await?;
    let staged: Option<Staged> = sqlx::query_as(
        "select i.site_id, s.origin, i.previous_start, i.current_start, p.csv
         from app.imports i join app.sites s on s.id = i.site_id join app.import_payloads p on p.import_id = i.id
         where i.id = $1 and i.state = 'staged'",
    )
    .bind(import_id)
    .fetch_optional(&mut *tx)
    .await?;
    let staged = staged.ok_or_else(|| JobError::permanent("import_gone", "The staged import no longer exists."))?;

    match parse(&staged.csv, &staged.origin, staged.previous_start, staged.current_start) {
        Ok(facts) => {
            insert_facts(&mut tx, job, staged.site_id, import_id, &facts).await?;
            publish(&mut tx, import_id).await?;
            job.succeed(tx).await
        }
        Err(message) => {
            sqlx::query("update app.imports set state = 'failed', notes = array[$2] where id = $1")
                .bind(import_id)
                .bind(&message)
                .execute(&mut *tx)
                .await?;
            sqlx::query("select app.finish_job('failed', 'invalid_input', $1)").bind(&message).execute(&mut *tx).await?;
            Ok(tx.commit().await?)
        }
    }
}

pub fn parse(csv: &[u8], origin: &str, previous_start: NaiveDate, current_start: NaiveDate) -> Result<Vec<PageFact>, String> {
    let text = std::str::from_utf8(csv).map_err(|_| "The file is not UTF-8 text.".to_string())?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let site = Url::parse(origin).map_err(|_| "The site address is not valid.".to_string())?.origin();
    let mut reader = csv::ReaderBuilder::new().has_headers(false).flexible(true).from_reader(text.as_bytes());
    let mut records = reader.records();
    let header = records.next().transpose().map_err(|_| "The file could not be read as CSV.".to_string())?;
    if header.is_none_or(|h| h != vec!["window", "scope", "page", "clicks", "impressions"]) {
        return Err("The columns must be window, scope, page, clicks, impressions, in that order.".into());
    }
    let mut facts = Vec::new();
    let mut seen = HashSet::new();
    let mut windows = HashSet::new();
    for (index, record) in records.enumerate() {
        let row = i32::try_from(index + 2).map_err(|_| "The file has too many rows.".to_string())?;
        let record = record.map_err(|_| format!("Row {row} could not be read as CSV."))?;
        let [window, scope, page, clicks, impressions] = <[&str; 5]>::try_from(record.iter().collect::<Vec<_>>())
            .map_err(|_| format!("Row {row} does not have five columns."))?;
        let period = match window {
            "previous" => "previous",
            "current" => "current",
            _ => return Err(format!("Row {row} has an unknown window.")),
        };
        let scope = match scope {
            "overall" => "overall",
            "generativeAi" => "generativeAi",
            _ => return Err(format!("Row {row} has an unknown scope.")),
        };
        check_page(page, &site).map_err(|reason| format!("Row {row} {reason}"))?;
        let start = if period == "previous" { previous_start } else { current_start };
        if scope == "generativeAi" && start < AI_REPORTING_START {
            return Err(format!("Row {row} has Google AI data from before 18 May 2026, when reporting started."));
        }
        if !seen.insert((period, scope, page.to_string())) {
            return Err(format!("Row {row} repeats a page that is already in the same window and scope."));
        }
        windows.insert((period, scope));
        facts.push(PageFact {
            period,
            scope,
            page: page.to_string(),
            clicks: count(clicks).ok_or_else(|| format!("Row {row} has a click count that is not a whole number."))?,
            impressions: count(impressions).ok_or_else(|| format!("Row {row} has an impression count that is not a whole number."))?,
            position: None,
            source_row: row,
        });
    }
    if !windows.contains(&("previous", "overall")) || !windows.contains(&("current", "overall")) {
        return Err("The file needs overall rows for both windows.".into());
    }
    Ok(facts)
}

pub fn check_page(page: &str, site: &url::Origin) -> Result<(), &'static str> {
    if page.len() > 4000 {
        return Err("has a page address that is too long.");
    }
    if page.contains(['#', '\\']) || page.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("has a page address with a fragment, space or backslash.");
    }
    let url = Url::parse(page).map_err(|_| "does not have an absolute page address.")?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("has a page address with credentials.");
    }
    if &url.origin() != site {
        return Err("belongs to a different site.");
    }
    Ok(())
}

fn count(value: &str) -> Option<i64> {
    (!value.is_empty() && value.bytes().all(|b| b.is_ascii_digit())).then(|| value.parse().ok()).flatten()
}

pub async fn insert_facts(
    tx: &mut Transaction<'static, Postgres>,
    job: &Job,
    site_id: Uuid,
    import_id: Uuid,
    facts: &[PageFact],
) -> sqlx::Result<()> {
    for chunk in facts.chunks(5000) {
        sqlx::query(
            "insert into app.page_facts (organization_id, project_id, site_id, import_id, period, scope, page, clicks, impressions, position, source_row)
             select $1, $2, $3, $4, * from unnest($5::text[], $6::text[], $7::text[], $8::bigint[], $9::bigint[], $10::float8[], $11::int[])",
        )
        .bind(job.organization_id)
        .bind(job.project_id)
        .bind(site_id)
        .bind(import_id)
        .bind(chunk.iter().map(|f| f.period).collect::<Vec<_>>())
        .bind(chunk.iter().map(|f| f.scope).collect::<Vec<_>>())
        .bind(chunk.iter().map(|f| f.page.as_str()).collect::<Vec<_>>())
        .bind(chunk.iter().map(|f| f.clicks).collect::<Vec<_>>())
        .bind(chunk.iter().map(|f| f.impressions).collect::<Vec<_>>())
        .bind(chunk.iter().map(|f| f.position).collect::<Vec<_>>())
        .bind(chunk.iter().map(|f| f.source_row).collect::<Vec<_>>())
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

/// Makes this revision the visible one. An older revision that finishes late never replaces a newer one.
pub async fn publish(tx: &mut Transaction<'static, Postgres>, import_id: Uuid) -> sqlx::Result<()> {
    sqlx::query("select pg_advisory_xact_lock(hashtextextended(site_id::text || fingerprint, 0)) from app.imports where id = $1")
        .bind(import_id)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "update app.imports o set state = 'superseded' from app.imports n
         where n.id = $1 and o.site_id = n.site_id and o.fingerprint = n.fingerprint and o.state = 'published' and o.revision < n.revision",
    )
    .bind(import_id)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "update app.imports n set published_at = now(), state = case when exists (
             select from app.imports o where o.site_id = n.site_id and o.fingerprint = n.fingerprint and o.state = 'published'
         ) then 'superseded' else 'published' end
         where n.id = $1",
    )
    .bind(import_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    const DEMO: &str = include_str!("../../../tests/fixtures/demo/pages.csv");

    fn day(text: &str) -> NaiveDate {
        text.parse().unwrap()
    }
    fn load(csv: &str) -> Result<Vec<PageFact>, String> {
        parse(csv.as_bytes(), "https://example.org", day("2026-10-05"), day("2026-11-02"))
    }

    #[test]
    fn reads_every_demo_row_and_keeps_source_rows() {
        let facts = load(DEMO).unwrap();
        assert_eq!(facts.len(), 10);
        assert_eq!((facts[1].clicks, facts[1].source_row), (70, 3));
        assert_eq!(facts[6].clicks, 0, "an explicit zero is kept");
    }

    #[test]
    fn refuses_repeated_rows() {
        let repeated = format!("{}\nprevious,overall,https://example.org/guide,100,1000\n", DEMO.trim());
        assert!(load(&repeated).unwrap_err().contains("repeats a page"));
    }

    #[test]
    fn refuses_bad_counts() {
        for bad in ["-1", "12.3", "1e2", "NaN", "", "9223372036854775808", "+5"] {
            assert!(load(&DEMO.replacen(",100,1000", &format!(",{bad},1000"), 1)).is_err(), "{bad}");
        }
    }

    #[test]
    fn refuses_pages_outside_the_site() {
        for bad in ["http://example.org", "https://example.org.other.test", "https://u@example.org", "https://example.org:81", "https://example.org/#", "/relative"] {
            assert!(load(&DEMO.replacen("https://example.org", bad, 1)).is_err(), "{bad}");
        }
    }

    #[test]
    fn refuses_other_columns_and_missing_windows() {
        assert!(load(&DEMO.replacen("clicks,impressions", "clicks,extra,impressions", 1)).is_err());
        let previous_only: Vec<_> = DEMO.lines().filter(|l| !l.starts_with("current,overall")).collect();
        assert!(load(&previous_only.join("\n")).unwrap_err().contains("both windows"));
    }

    #[test]
    fn refuses_ai_rows_from_before_google_reported_them() {
        let result = parse(DEMO.as_bytes(), "https://example.org", day("2026-04-20"), day("2026-05-18"));
        assert!(result.unwrap_err().contains("18 May 2026"));
    }
}
