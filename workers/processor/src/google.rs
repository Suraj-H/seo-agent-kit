//! Property discovery and sync for customer-authorised, read-only Google connections.
use crate::config::Config;
use crate::error::{JobError, JobResult};
use crate::import::{AI_REPORTING_START, PageFact, check_page, insert_facts, publish};
use crate::lease::Job;
use crate::{crypto, http};
use chrono::{Days, NaiveDate, Utc};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use reqwest::Client;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgPool};
use url::Url;
use uuid::Uuid;

const PAGE_SIZE: usize = 25_000;
/// Our own limit on one request: the 50,000 rows with the most clicks. A note says so when it is reached.
const MAX_PAGES: usize = 2;
/// Small enough that a page of long addresses stays under the reply limit in http.rs.
const GA4_PAGE_SIZE: usize = 25_000;
/// How far back to look for the newest final day. It covers both windows even when a small site has quiet weeks.
const LOOK_BACK_DAYS: u64 = 400;

#[derive(FromRow)]
struct Connection {
    id: Uuid,
    site_id: Uuid,
    provider: String,
    property: Option<String>,
    state: String,
    sealed: Vec<u8>,
    origin: String,
}

struct Windows {
    previous: (NaiveDate, NaiveDate),
    current: (NaiveDate, NaiveDate),
}

impl Windows {
    /// Two adjacent 28-day windows, so weekdays match.
    fn ending(end: NaiveDate) -> Self {
        let back = |days| end - Days::new(days);
        Self { previous: (back(55), back(28)), current: (back(27), end) }
    }
    fn each(&self) -> [(&'static str, (NaiveDate, NaiveDate)); 2] {
        [("previous", self.previous), ("current", self.current)]
    }
}

async fn load(pool: &PgPool, job: &Job) -> JobResult<Connection> {
    let mut tx = job.begin(pool).await?;
    let found: Option<Connection> = sqlx::query_as(
        "select c.id, c.site_id, c.provider, c.property, c.state, k.sealed, s.origin
         from app.connections c join app.connection_credentials k on k.connection_id = c.id join app.sites s on s.id = c.site_id
         where c.id = $1",
    )
    .bind(job.connection_id)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    found.ok_or_else(|| JobError::permanent("disconnected", "The Google connection was removed."))
}

async fn access_token(config: &Config, client: &Client, connection: &Connection) -> JobResult<String> {
    let refresh = crypto::open(&config.token_key, connection.id, &connection.sealed)?;
    let reply = http::google(client.post(&config.endpoints.google_token).form(&[
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh.as_str()),
        ("client_id", config.google_client_id.as_str()),
        ("client_secret", config.google_client_secret.as_str()),
    ]))
    .await?;
    reply["access_token"].as_str().map(String::from).ok_or_else(|| JobError::permanent("google_refused", "Google did not return an access token."))
}

/// Runs a Google job and marks the connection when access is gone.
pub async fn run(config: &Config, client: &Client, pool: &PgPool, job: &Job) -> JobResult {
    let connection = load(pool, job).await?;
    let result = match job.kind.as_str() {
        "google_properties" => discover(config, client, pool, job, &connection).await,
        _ => sync(config, client, pool, job, &connection).await,
    };
    if let Err(JobError::Permanent { code: "google_access_revoked" | "google_access_lost" | "credential_unreadable", .. }) = &result {
        let mut tx = job.begin(pool).await?;
        sqlx::query("update app.connections set state = 'reconnect_needed' where id = $1").bind(connection.id).execute(&mut *tx).await?;
        tx.commit().await?;
    }
    result
}

async fn discover(config: &Config, client: &Client, pool: &PgPool, job: &Job, connection: &Connection) -> JobResult {
    let token = access_token(config, client, connection).await?;
    let mut properties = Vec::new();
    if connection.provider == "gsc" {
        let reply = http::google(client.get(format!("{}/sites", config.endpoints.search_console)).bearer_auth(&token)).await?;
        for site in reply["siteEntry"].as_array().into_iter().flatten() {
            if let (Some(id), Some(level)) = (site["siteUrl"].as_str(), site["permissionLevel"].as_str())
                && level != "siteUnverifiedUser"
            {
                properties.push(json!({"id": id, "name": id, "timeZone": "America/Los_Angeles"}));
            }
        }
    } else {
        let mut next: Option<String> = None;
        loop {
            let mut request = client.get(format!("{}/accountSummaries", config.endpoints.analytics_admin)).query(&[("pageSize", "200")]);
            if let Some(token) = &next {
                request = request.query(&[("pageToken", token)]);
            }
            let reply = http::google(request.bearer_auth(&token)).await?;
            for account in reply["accountSummaries"].as_array().into_iter().flatten() {
                for property in account["propertySummaries"].as_array().into_iter().flatten() {
                    if let Some(id) = property["property"].as_str() {
                        let name = format!("{} / {}", account["displayName"].as_str().unwrap_or("?"), property["displayName"].as_str().unwrap_or("?"));
                        properties.push(json!({"id": id, "name": name}));
                    }
                }
            }
            next = reply["nextPageToken"].as_str().filter(|t| !t.is_empty()).map(String::from);
            if next.is_none() || properties.len() > 2000 {
                break;
            }
        }
    }
    let mut tx = job.begin(pool).await?;
    sqlx::query("update app.connections set available_properties = $2 where id = $1")
        .bind(connection.id)
        .bind(Value::Array(properties))
        .execute(&mut *tx)
        .await?;
    job.succeed(tx).await
}

async fn sync(config: &Config, client: &Client, pool: &PgPool, job: &Job, connection: &Connection) -> JobResult {
    let property = match (&connection.property, connection.state.as_str()) {
        (Some(property), "active") => property.clone(),
        _ => return Err(JobError::permanent("no_property", "Choose a property before syncing.")),
    };
    let token = access_token(config, client, connection).await?;
    let batch = if connection.provider == "gsc" {
        search_console(config, client, &token, &property, &connection.origin).await?
    } else {
        analytics(config, client, &token, &property, &connection.origin).await?
    };
    store(config, pool, job, connection, &property, batch).await
}

/// Period, page, query, clicks, impressions, position.
type QueryRow = (&'static str, String, String, i64, i64, Option<f64>);

#[derive(Default)]
struct Batch {
    source: &'static str,
    grain: &'static str,
    filters: String,
    time_zone: String,
    windows: Option<Windows>,
    pages: Vec<PageFact>,
    queries: Vec<QueryRow>,
    totals: Vec<(NaiveDate, &'static str, i64, i64)>,
    sessions: Vec<(&'static str, String, i64, f64)>,
    notes: Vec<String>,
}

impl Batch {
    /// Google may return equal rows in any order. A fixed order gives the same data the same digest.
    /// For the same reason a row on the edge of a page can come twice, and then another one is missing.
    fn tidy(&mut self) {
        self.pages.sort_by(|a, b| (a.period, a.scope, &a.page).cmp(&(b.period, b.scope, &b.page)));
        self.queries.sort_by(|a, b| (a.0, &a.1, &a.2).cmp(&(b.0, &b.1, &b.2)));
        self.totals.sort_unstable();
        self.sessions.sort_by(|a, b| (a.0, &a.1).cmp(&(b.0, &b.1)));
        let before = self.pages.len() + self.queries.len() + self.sessions.len();
        self.pages.dedup_by(|a, b| (a.period, a.scope, &a.page) == (b.period, b.scope, &b.page));
        self.queries.dedup_by(|a, b| (a.0, &a.1, &a.2) == (b.0, &b.1, &b.2));
        self.sessions.dedup_by(|a, b| (a.0, &a.1) == (b.0, &b.1));
        let repeated = before - self.pages.len() - self.queries.len() - self.sessions.len();
        if repeated > 0 {
            self.notes.push(format!("Google repeated {repeated} rows between reply pages, so as many others may be missing."));
        }
    }
}

fn whole(value: &Value) -> JobResult<i64> {
    let number = value.as_f64().or_else(|| value.as_str().and_then(|s| s.parse().ok()));
    match number {
        #[allow(clippy::cast_possible_truncation)]
        Some(n) if n >= 0.0 && n.fract() == 0.0 && n < 9e15 => Ok(n as i64),
        _ => Err(JobError::permanent("unexpected_data", "Google returned a count that is not a whole number.")),
    }
}

/// One row for each day that has final data.
async fn daily(
    client: &Client,
    endpoint: &str,
    token: &str,
    scope: &'static str,
    (start, end): (NaiveDate, NaiveDate),
) -> JobResult<Vec<(NaiveDate, &'static str, i64, i64)>> {
    let body = json!({"startDate": start, "endDate": end, "type": "web", "scope": scope, "dataState": "final",
        "dimensions": ["date"], "aggregationType": "byProperty", "rowLimit": 1000});
    let reply = http::google(client.post(endpoint).bearer_auth(token).json(&body)).await?;
    let mut days = Vec::new();
    for row in reply["rows"].as_array().into_iter().flatten() {
        let day = row.pointer("/keys/0").and_then(Value::as_str).and_then(|d| d.parse().ok());
        let day = day.ok_or_else(|| JobError::permanent("unexpected_data", "Google returned a day that is not a date."))?;
        days.push((day, scope, whole(&row["clicks"])?, whole(&row["impressions"])?));
    }
    Ok(days)
}

async fn search_console(config: &Config, client: &Client, token: &str, property: &str, origin: &str) -> JobResult<Batch> {
    let pacific = Utc::now().with_timezone(&chrono_tz::America::Los_Angeles).date_naive();
    let site = Url::parse(origin).map_err(|_| JobError::permanent("bad_site", "The site address is not valid."))?.origin();
    let endpoint = format!("{}/sites/{}/searchAnalytics/query", config.endpoints.search_console, utf8_percent_encode(property, NON_ALPHANUMERIC));
    let only_site = format!("^{}/", origin.replace('.', "\\."));
    let mut batch = Batch {
        source: "gsc_api",
        grain: "page",
        filters: format!("page matches {only_site}; all devices and countries; final data"),
        time_zone: "America/Los_Angeles".into(),
        ..Batch::default()
    };
    // Totals are a separate request without page grouping, for the whole property. They also show the newest final day.
    // A window that ends on a later day would be short, and every page would seem to lose clicks.
    let newest = pacific - Days::new(3);
    let overall = daily(client, &endpoint, token, "overall", (newest - Days::new(LOOK_BACK_DAYS), newest)).await?;
    let Some(last) = overall.iter().map(|t| t.0).max() else {
        return Err(JobError::permanent("no_rows", "Google returned no final days for this property. The last good data is kept."));
    };
    let windows = Windows::ending(last);
    if last < newest {
        batch.notes.push(format!("Google has final data up to {last}, so the windows end on that day."));
    }
    batch.totals.extend(overall.into_iter().filter(|t| t.0 >= windows.previous.0));
    let ai_available = windows.previous.0 >= AI_REPORTING_START;
    if !ai_available {
        batch.notes.push("Google AI rows are left out because the earlier window starts before 18 May 2026.".into());
    }
    let mut row_number = 0i32;
    let mut unusable = 0;
    for (period, (start, end)) in windows.each() {
        for (scope, wanted, dimensions) in
            [("overall", true, vec!["page"]), ("generativeAi", ai_available, vec!["page"]), ("overall", true, vec!["page", "query"])]
        {
            if !wanted {
                continue;
            }
            let mut complete = false;
            for index in 0..MAX_PAGES {
                let body = json!({
                    "startDate": start, "endDate": end, "type": "web", "scope": scope, "dataState": "final", "dimensions": dimensions,
                    "dimensionFilterGroups": [{"groupType": "and", "filters": [{"dimension": "page", "operator": "includingRegex", "expression": only_site}]}],
                    "rowLimit": PAGE_SIZE, "startRow": index * PAGE_SIZE,
                });
                let reply = http::google(client.post(&endpoint).bearer_auth(token).json(&body)).await?;
                let rows = reply["rows"].as_array().map(Vec::as_slice).unwrap_or_default();
                for row in rows {
                    let keys: Vec<&str> = row["keys"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
                    let (clicks, impressions, position) = (whole(&row["clicks"])?, whole(&row["impressions"])?, row["position"].as_f64());
                    match (keys.as_slice(), dimensions.len()) {
                        ([page], 1) => {
                            if check_page(page, &site).is_err() {
                                unusable += 1;
                                continue;
                            }
                            row_number += 1;
                            batch.pages.push(PageFact { period, scope, page: (*page).into(), clicks, impressions, position, source_row: row_number });
                        }
                        ([page, query], 2) => {
                            if check_page(page, &site).is_ok() {
                                batch.queries.push((period, (*page).into(), query.chars().take(2000).collect(), clicks, impressions, position));
                            }
                        }
                        _ => return Err(JobError::permanent("unexpected_data", "Google returned rows with different dimensions than requested.")),
                    }
                }
                if rows.is_empty() || rows.len() < PAGE_SIZE {
                    complete = true;
                    break;
                }
            }
            if !complete {
                batch.notes.push(format!(
                    "Only the {} rows with the most clicks were read for the {period} window ({scope}, {}).",
                    PAGE_SIZE * MAX_PAGES,
                    dimensions.join(" and ")
                ));
            }
        }
    }
    if unusable > 0 {
        batch.notes.push(format!("{unusable} rows had an address that cannot be one page, such as one with a # part, and are left out."));
    }
    if ai_available {
        batch.totals.extend(daily(client, &endpoint, token, "generativeAi", (windows.previous.0, windows.current.1)).await?);
        if !batch.pages.iter().any(|p| p.scope == "generativeAi") {
            batch.notes.push("Google returned no AI rows for these windows. That means unknown, not zero.".into());
        }
    }
    batch.windows = Some(windows);
    Ok(batch)
}

async fn analytics(config: &Config, client: &Client, token: &str, property: &str, origin: &str) -> JobResult<Batch> {
    let pacific = Utc::now().with_timezone(&chrono_tz::America::Los_Angeles).date_naive();
    let windows = Windows::ending(pacific - Days::new(3));
    let site = Url::parse(origin).map_err(|_| JobError::permanent("bad_site", "The site address is not valid."))?;
    let host = site.host_str().unwrap_or_default();
    let equals = |field: &str, value: &str| json!({"filter": {"fieldName": field, "stringFilter": {"matchType": "EXACT", "value": value}}});
    let mut batch = Batch {
        source: "ga4_api",
        grain: "landing_page",
        filters: format!("session source google, medium organic, host {host}; metrics sessions and keyEvents"),
        ..Batch::default()
    };
    let (mut unset, mut unset_sessions) = (0, 0);
    for (period, (start, end)) in windows.each() {
        let mut offset = 0;
        loop {
            let body = json!({
                "dateRanges": [{"startDate": start, "endDate": end}],
                "dimensions": [{"name": "landingPagePlusQueryString"}],
                "metrics": [{"name": "sessions"}, {"name": "keyEvents"}],
                "dimensionFilter": {"andGroup": {"expressions": [equals("sessionSource", "google"), equals("sessionMedium", "organic"), equals("hostName", host)]}},
                "orderBys": [{"dimension": {"dimensionName": "landingPagePlusQueryString"}}],
                "limit": GA4_PAGE_SIZE.to_string(), "offset": offset.to_string(),
            });
            let reply = http::google(client.post(format!("{}/{property}:runReport", config.endpoints.analytics_data)).bearer_auth(token).json(&body)).await?;
            let zone = reply.pointer("/metadata/timeZone").and_then(Value::as_str);
            batch.time_zone = zone.ok_or_else(|| JobError::permanent("unexpected_data", "Google Analytics did not return its time zone."))?.into();
            if reply.pointer("/metadata/subjectToThresholding").and_then(Value::as_bool) == Some(true) {
                batch.notes.push(format!("Google Analytics hid small groups in the {period} window."));
            }
            if reply.pointer("/metadata/samplingMetadatas").and_then(Value::as_array).is_some_and(|a| !a.is_empty()) {
                batch.notes.push(format!("Google Analytics sampled the {period} window."));
            }
            let rows = reply["rows"].as_array().map(Vec::as_slice).unwrap_or_default();
            for row in rows {
                let path = row.pointer("/dimensionValues/0/value").and_then(Value::as_str).unwrap_or_default();
                let page = format!("{origin}{path}");
                if !path.starts_with('/') || check_page(&page, &site.origin()).is_err() {
                    unset += 1;
                    unset_sessions += whole(&row["metricValues"][0]["value"])?;
                    continue;
                }
                let events = row.pointer("/metricValues/1/value").and_then(Value::as_str).and_then(|v| v.parse::<f64>().ok());
                let events = events
                    .filter(|v| v.is_finite() && *v >= 0.0)
                    .ok_or_else(|| JobError::permanent("unexpected_data", "Google Analytics returned an invalid key event count."))?;
                batch.sessions.push((period, page, whole(&row["metricValues"][0]["value"])?, events));
            }
            offset += rows.len();
            if rows.is_empty() || offset >= usize::try_from(reply["rowCount"].as_u64().unwrap_or(0)).unwrap_or(0) {
                break;
            }
        }
    }
    if unset > 0 {
        batch.notes.push(format!("{unset} Analytics rows ({unset_sessions} sessions) had no usable landing page and are left out."));
    }
    batch.windows = Some(windows);
    Ok(batch)
}

async fn store(config: &Config, pool: &PgPool, job: &Job, connection: &Connection, property: &str, mut batch: Batch) -> JobResult {
    batch.tidy();
    let Some(windows) = &batch.windows else {
        return Err(JobError::permanent("bad_job", "The sync has no dates."));
    };
    let has_both = |p: &str| batch.pages.iter().any(|f| f.scope == "overall" && f.period == p) || batch.sessions.iter().any(|s| s.0 == p);
    if !has_both("previous") || !has_both("current") {
        return Err(JobError::permanent("no_rows", "Google returned no rows for one of the windows. The last good data is kept."));
    }
    let mut digest = Sha256::new();
    for f in &batch.pages {
        // Row numbers follow Google's order, which is arbitrary for ties, so they are not part of the content digest.
        digest.update(format!("{}|{}|{}|{}|{}|{:?}\n", f.period, f.scope, f.page, f.clicks, f.impressions, f.position));
    }
    digest.update(format!("{:?}{:?}{:?}", batch.queries, batch.totals, batch.sessions));
    let sha: String = digest.finalize().iter().map(|b| format!("{b:02x}")).collect();

    let mut tx = job.begin(pool).await?;
    let zone = &batch.time_zone;
    // The same lock as the web upload, so revision numbers stay unique and in order.
    sqlx::query("select pg_advisory_xact_lock(hashtextextended($1::text, 1))").bind(connection.site_id).execute(&mut *tx).await?;
    let import_id: Option<Uuid> = sqlx::query_scalar(
        "with spec as (select $5::text source, $6::text property, $7::text grain, $8::text filters, $9::text zone, $10::date ps, $11::date pe, $12::date cs, $13::date ce)
         insert into app.imports (organization_id, project_id, site_id, source, label, property, search_type, grain, filters, time_zone,
             previous_start, previous_end, current_start, current_end, coverage, exported_on, source_revision, input_sha256, revision, notes, created_by)
         select $1, $2, $3, source, $4, property, case source when 'ga4_api' then 'organic' else 'web' end, grain, filters, zone, ps, pe, cs, ce, 'partial',
             greatest((now() at time zone zone)::date, ce + 1), 'sync ' || to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI') || ' UTC', $14,
             1 + coalesce((select max(revision) from app.imports i where i.site_id = $3 and i.source = spec.source and i.property = spec.property
                 and i.previous_start = ps and i.current_end = ce), 0), $15, 'worker'
         from spec
         on conflict (organization_id, project_id, site_id, fingerprint, input_sha256) where state in ('staged', 'published') do nothing
         returning id",
    )
    .bind(job.organization_id)
    .bind(job.project_id)
    .bind(connection.site_id)
    .bind(config.data_label)
    .bind(batch.source)
    .bind(property)
    .bind(batch.grain)
    .bind(&batch.filters)
    .bind(zone)
    .bind(windows.previous.0)
    .bind(windows.previous.1)
    .bind(windows.current.0)
    .bind(windows.current.1)
    .bind(&sha)
    .bind(&batch.notes)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(import_id) = import_id {
        insert_facts(&mut tx, job, connection.site_id, import_id, &batch.pages).await?;
        for chunk in batch.queries.chunks(5000) {
            sqlx::query(
                "insert into app.query_facts (organization_id, project_id, site_id, import_id, period, page, query, clicks, impressions, position)
                 select $1, $2, $3, $4, * from unnest($5::text[], $6::text[], $7::text[], $8::bigint[], $9::bigint[], $10::float8[]) on conflict do nothing",
            )
            .bind(job.organization_id)
            .bind(job.project_id)
            .bind(connection.site_id)
            .bind(import_id)
            .bind(chunk.iter().map(|q| q.0).collect::<Vec<_>>())
            .bind(chunk.iter().map(|q| q.1.as_str()).collect::<Vec<_>>())
            .bind(chunk.iter().map(|q| q.2.as_str()).collect::<Vec<_>>())
            .bind(chunk.iter().map(|q| q.3).collect::<Vec<_>>())
            .bind(chunk.iter().map(|q| q.4).collect::<Vec<_>>())
            .bind(chunk.iter().map(|q| q.5).collect::<Vec<_>>())
            .execute(&mut *tx)
            .await?;
        }
        sqlx::query(
            "insert into app.property_totals (organization_id, project_id, site_id, import_id, day, scope, clicks, impressions)
             select $1, $2, $3, $4, * from unnest($5::date[], $6::text[], $7::bigint[], $8::bigint[])",
        )
        .bind(job.organization_id)
        .bind(job.project_id)
        .bind(connection.site_id)
        .bind(import_id)
        .bind(batch.totals.iter().map(|t| t.0).collect::<Vec<_>>())
        .bind(batch.totals.iter().map(|t| t.1).collect::<Vec<_>>())
        .bind(batch.totals.iter().map(|t| t.2).collect::<Vec<_>>())
        .bind(batch.totals.iter().map(|t| t.3).collect::<Vec<_>>())
        .execute(&mut *tx)
        .await?;
        for chunk in batch.sessions.chunks(5000) {
            sqlx::query(
                "insert into app.ga4_facts (organization_id, project_id, site_id, import_id, period, page, sessions, key_events)
                 select $1, $2, $3, $4, * from unnest($5::text[], $6::text[], $7::bigint[], $8::float8[])",
            )
            .bind(job.organization_id)
            .bind(job.project_id)
            .bind(connection.site_id)
            .bind(import_id)
            .bind(chunk.iter().map(|s| s.0).collect::<Vec<_>>())
            .bind(chunk.iter().map(|s| s.1.as_str()).collect::<Vec<_>>())
            .bind(chunk.iter().map(|s| s.2).collect::<Vec<_>>())
            .bind(chunk.iter().map(|s| s.3).collect::<Vec<_>>())
            .execute(&mut *tx)
            .await?;
        }
        publish(&mut tx, import_id).await?;
    }
    sqlx::query("update app.connections set last_synced_at = now(), property_time_zone = $2 where id = $1")
        .bind(connection.id)
        .bind(zone)
        .execute(&mut *tx)
        .await?;
    job.succeed(tx).await
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use chrono::Datelike;

    #[test]
    fn windows_are_equal_adjacent_and_start_on_the_same_weekday() {
        let w = Windows::ending("2026-11-29".parse().unwrap());
        assert_eq!(w.current, ("2026-11-02".parse().unwrap(), "2026-11-29".parse().unwrap()));
        assert_eq!(w.previous, ("2026-10-05".parse().unwrap(), "2026-11-01".parse().unwrap()));
        assert_eq!(w.previous.0.weekday(), w.current.0.weekday());
    }

    #[test]
    fn rows_in_another_order_are_the_same_data() {
        let row = |page: &str| PageFact { period: "current", scope: "overall", page: page.into(), clicks: 5, impressions: 9, position: None, source_row: 1 };
        let pages = |names: [&str; 2]| {
            let mut batch = Batch { pages: names.map(row).into(), ..Batch::default() };
            batch.tidy();
            batch.pages.into_iter().map(|p| p.page).collect::<Vec<_>>()
        };
        assert_eq!(pages(["a", "b"]), pages(["b", "a"]));
        assert_eq!(pages(["a", "a"]), ["a"], "a repeated row is kept once");
    }

    #[test]
    fn counts_must_be_whole() {
        assert_eq!(whole(&json!(12.0)).unwrap(), 12);
        assert_eq!(whole(&json!("7")).unwrap(), 7);
        for bad in [json!(1.5), json!(-1), json!("x"), json!(null)] {
            assert!(whole(&bad).is_err());
        }
    }
}
