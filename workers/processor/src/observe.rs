//! Sends one prompt to one provider and records what came back.
use crate::brands::{self, Brand};
use crate::config::Config;
use crate::error::{JobError, JobResult, over_limit};
use crate::http::{self, Reply};
use crate::lease::Job;
use crate::providers::{self, Answer, Ask, Search};
use chrono::{DateTime, Utc};
use reqwest::{Client, StatusCode};
use serde_json::Value;
use sqlx::{FromRow, PgPool};
use uuid::Uuid;

#[derive(FromRow)]
struct Observation {
    id: Uuid,
    provider: String,
    mode: String,
    requested_model: String,
    dispatched_at: Option<DateTime<Utc>>,
    prompt: String,
    transport: String,
    fixture_set: Option<String>,
    locale: String,
    brand_ids: Vec<Uuid>,
    allowed: bool,
}

/// Id, name, aliases, text that is not the brand, domains.
type BrandRow = (Uuid, String, Vec<String>, Vec<String>, Vec<String>);

pub async fn run(config: &Config, client: &Client, pool: &PgPool, job: &Job) -> JobResult {
    let id: Option<Uuid> = job.payload.get("observationId").and_then(Value::as_str).and_then(|v| v.parse().ok());
    let mut tx = job.begin(pool).await?;
    let observation: Option<Observation> = sqlx::query_as(
        "select o.id, o.provider, o.mode, o.requested_model, o.dispatched_at, p.text as prompt, r.transport, r.fixture_set, r.locale, r.brand_ids,
                (m.state = 'approved' and m.may_collect and m.may_store and m.may_analyse and m.may_display and m.expires_on >= current_date) is true as allowed
         from app.observations o join app.runs r on r.id = o.run_id join app.prompts p on p.id = o.prompt_id
         join app.provider_modes m on m.provider = o.provider and m.mode = o.mode
         where o.id = $1 and o.status = 'scheduled'",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    let Some(o) = observation else { return Err(JobError::permanent("bad_job", "The observation is no longer waiting.")) };
    if o.dispatched_at.is_some() {
        return Err(JobError::Uncertain {
            message: "The worker stopped after sending this request. Check the provider's records before sending it again.".into(),
        });
    }
    let live = o.transport == "live";
    let mode_key = format!("{}/{}", o.provider, o.mode);
    if live != config.live {
        return Err(JobError::permanent("wrong_environment", "This run was scheduled for a different integration mode."));
    }
    // Checked again here because approval can expire while a job waits.
    if live && !(config.paid_calls && o.allowed && config.approved_modes.contains(&mode_key)) {
        return Err(JobError::permanent("not_approved", "Paid calls for this provider mode are not approved."));
    }
    let ask = Ask { provider: &o.provider, mode: &o.mode, model: &o.requested_model, prompt: &o.prompt, locale: &o.locale };
    let mut request = providers::request(client, config, &ask)
        .ok_or_else(|| JobError::permanent("unsupported_mode", "There is no adapter for this provider mode."))?
        .map_err(|message| JobError::permanent("missing_key", message))?;
    if let Some(set) = &o.fixture_set {
        request = request.header("x-fixture-set", set);
    }

    let mut tx = job.begin(pool).await?;
    let sent = sqlx::query("select app.mark_dispatched($1, $2)").bind(o.id).bind(live.then_some(config.daily_cap_micros)).execute(&mut *tx).await;
    sent.map_err(over_limit)?;
    tx.commit().await?;

    let body = match http::send(request).await {
        Reply::Json(status, body) if status.is_success() => body,
        Reply::Json(StatusCode::TOO_MANY_REQUESTS, _) => {
            return undo_dispatch(pool, job, o.id, JobError::retry("rate_limited", "The provider's request limit is reached.", 60)).await;
        }
        // A 408 can come from a gateway after the provider took the request, so it is unclear, not refused.
        Reply::Json(status, _) if status.is_client_error() && status != StatusCode::REQUEST_TIMEOUT => {
            return Err(JobError::permanent("provider_rejected", format!("The provider rejected the request (status {}).", status.as_u16())));
        }
        Reply::NotSent => return undo_dispatch(pool, job, o.id, JobError::retry("provider_unreachable", "The provider could not be reached.", 30)).await,
        Reply::Json(..) | Reply::Unknown => {
            return Err(JobError::Uncertain { message: "The provider did not confirm the result. The request may have been charged.".into() });
        }
    };
    let answer = providers::parse(&o.provider, &body).unwrap_or_else(|problem| Answer {
        exclusion: Some(format!("The response could not be read: {problem}.")),
        usage: Value::Null,
        ..Answer::default()
    });
    save(pool, job, &o, live, answer).await
}

/// The provider definitely did not accept the request, so sending it again is safe.
async fn undo_dispatch(pool: &PgPool, job: &Job, id: Uuid, error: JobError) -> JobResult {
    let mut tx = job.begin(pool).await?;
    sqlx::query("update app.observations set dispatched_at = null where id = $1").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Err(error)
}

pub fn exclusion(mode: &str, answer: &Answer) -> Option<String> {
    if let Some(reason) = &answer.exclusion {
        return Some(reason.clone());
    }
    if providers::needs_search(mode) {
        match answer.search {
            Some(Search::Completed) => {}
            Some(Search::Failed) => return Some("The web search failed inside a successful response.".into()),
            _ => return Some("The provider answered without searching the web.".into()),
        }
    }
    answer.text.trim().is_empty().then(|| "The answer is empty.".into())
}

async fn save(pool: &PgPool, job: &Job, o: &Observation, live: bool, answer: Answer) -> JobResult {
    let exclusion = exclusion(&o.mode, &answer);
    let mut tx = job.begin(pool).await?;
    let updated = sqlx::query(
        "update app.observations set status = 'succeeded', eligible = $2, exclusion = $3, answer = $4, actual_model = $5, search_status = $6,
             usage = $7, cost_micros = $8, provider_request_id = $9, extraction_version = $10, observed_at = now()
         where id = $1 and status = 'scheduled'",
    )
    .bind(o.id)
    .bind(exclusion.is_none())
    .bind(&exclusion)
    .bind(answer.text.chars().take(100_000).collect::<String>())
    .bind(&answer.model)
    .bind(match answer.search {
        Some(Search::Completed) => Some("completed"),
        Some(Search::Failed) => Some("failed"),
        Some(Search::NotRun) => Some("not_run"),
        None => None,
    })
    .bind(&answer.usage)
    .bind(answer.cost_micros)
    .bind(&answer.request_id)
    .bind(brands::RULES)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if updated != 1 {
        return Err(JobError::permanent("bad_job", "The observation is no longer waiting."));
    }
    for (position, source) in (0i32..).zip(&answer.sources) {
        sqlx::query(
            "insert into app.observation_sources (organization_id, project_id, observation_id, position, url, title, domain, kind)
             values ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(job.organization_id)
        .bind(job.project_id)
        .bind(o.id)
        .bind(position)
        .bind(&source.url)
        .bind(&source.title)
        .bind(&source.domain)
        .bind(if source.cited { "cited" } else { "retrieved" })
        .execute(&mut *tx)
        .await?;
    }
    if exclusion.is_none() {
        let rows: Vec<BrandRow> = sqlx::query_as("select id, name::text, aliases, not_this, domains from app.brands where id = any($1)")
            .bind(&o.brand_ids)
            .fetch_all(&mut *tx)
            .await?;
        let tracked: Vec<(Uuid, Brand)> = rows
            .into_iter()
            .map(|(id, name, aliases, not_this, domains)| (id, Brand { names: std::iter::once(name).chain(aliases).collect(), not_this, domains }))
            .collect();
        for (brand_id, brand) in &tracked {
            let others: Vec<&Brand> = tracked.iter().filter(|(id, _)| id != brand_id).map(|(_, other)| other).collect();
            let presence = brands::find(&answer.text, &answer.sources, brand, &others);
            sqlx::query(
                "insert into app.observation_brands (organization_id, project_id, observation_id, brand_id, mentioned, recommended, cited, passage)
                 values ($1, $2, $3, $4, $5, $6, $7, $8)",
            )
            .bind(job.organization_id)
            .bind(job.project_id)
            .bind(o.id)
            .bind(brand_id)
            .bind(presence.mentioned)
            .bind(presence.recommended)
            .bind((o.mode != "gemini_direct" && !answer.citations_unclear).then_some(presence.cited))
            .bind(presence.passage)
            .execute(&mut *tx)
            .await?;
        }
    }
    sqlx::query("select app.settle_usage('observations', $1, 'settled', 1)").bind(o.id.to_string()).execute(&mut *tx).await?;
    if live {
        // Without a reported cost, the full reservation stays counted.
        sqlx::query("select app.settle_usage('provider_cost_micros', $1, 'settled', $2)")
            .bind(o.id.to_string())
            .bind(answer.cost_micros)
            .execute(&mut *tx)
            .await?;
    }
    job.succeed(tx).await
}
