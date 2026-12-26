//! An optional second possible cause for a suggestion. The model only picks from a fixed list. Free text could not be
//! checked: a word list never catches every way to state a false number, direction or cause.
use crate::config::Config;
use crate::error::{JobError, JobResult, over_limit};
use crate::http::{self, Reply};
use crate::lease::Job;
use crate::providers;
use reqwest::Client;
use serde_json::{Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const MODEL: &str = "claude-haiku-5-5";

const CAUSES: [(&str, &str); 6] = [
    ("demand", "People may search for this topic more or less at this time of year."),
    ("query_mix", "The mix of searches that show this page may have changed."),
    ("ranking", "The page may now appear in a different place in the results."),
    ("result_layout", "Google may show other features above the normal results for these searches."),
    ("rival", "A page on another site may now answer these searches better."),
    ("page_change", "The page, its title or its address may have changed between the two windows."),
];

pub async fn run(config: &Config, client: &Client, pool: &PgPool, job: &Job) -> JobResult {
    let id: Option<Uuid> = job.payload.get("recommendationId").and_then(Value::as_str).and_then(|v| v.parse().ok());
    let live = job.payload.get("transport").and_then(Value::as_str) == Some("live");
    if live != config.live || (live && !(config.paid_calls && config.approved_modes.iter().any(|m| m == "anthropic/explanation"))) {
        return Err(JobError::permanent("not_approved", "Model wording is not approved in this environment."));
    }
    let mut tx = job.begin(pool).await?;
    let row: Option<(String, Value)> = sqlx::query_as("select rule, facts from app.recommendations where id = $1").bind(id).fetch_optional(&mut *tx).await?;
    // Checked again here because approval can expire while a job waits.
    let approved: bool = sqlx::query_scalar(
        "select exists (select from app.provider_modes where provider = 'anthropic' and mode = 'explanation' and state = 'approved'
             and may_collect and may_store and may_display and expires_on >= current_date)",
    )
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    if live && !approved {
        return Err(JobError::permanent("not_approved", "Model wording is not approved for live use."));
    }
    let Some((rule, facts)) = row else { return Err(JobError::permanent("bad_job", "The recommendation no longer exists.")) };
    let facts = facts.as_object().cloned().unwrap_or_default();

    let key = if live { std::env::var("ANTHROPIC_API_KEY").unwrap_or_default() } else { "fixture-key".into() };
    if key.is_empty() {
        return Err(JobError::permanent("missing_key", "ANTHROPIC_API_KEY is not set."));
    }
    // Page addresses and other outside text are not sent. Only counts, the rule and the list are.
    let prompt = format!(
        "A web page's search results changed. Rule: {rule}. Recorded counts: {}. Possible causes: {}. \
         Pick the one cause an editor should check first. Reply with JSON only: {{\"cause\": string}}, where the string is one of the names.",
        Value::Object(facts),
        CAUSES.iter().map(|(name, text)| format!("{name}: {text}")).collect::<Vec<_>>().join(" ")
    );
    let request = providers::anthropic_request(client, &config.endpoints.anthropic, &key)
        .header("x-fixture-set", "explanation")
        .json(&json!({"model": MODEL, "max_tokens": 100, "messages": [{"role": "user", "content": prompt}]}));
    if live {
        let mut tx = job.begin(pool).await?;
        let sent = sqlx::query("select app.dispatch_spend($1, $2)").bind(job.id.to_string()).bind(config.daily_cap_micros).execute(&mut *tx).await;
        sent.map_err(over_limit)?;
        tx.commit().await?;
    }
    let body = match http::send(request).await {
        Reply::Json(status, body) if status.is_success() => body,
        Reply::Json(status, _) if status.is_client_error() && status != reqwest::StatusCode::REQUEST_TIMEOUT => {
            return Err(JobError::permanent("provider_rejected", "The provider rejected the request. The standard text is kept."));
        }
        Reply::NotSent => return Err(JobError::permanent("provider_unreachable", "The provider could not be reached. The standard text is kept.")),
        _ => return Err(JobError::Uncertain { message: "The provider did not confirm the result. The standard text is kept.".into() }),
    };
    let checked = providers::parse("anthropic", &body).and_then(|answer| check(&answer.text));
    let mut tx = job.begin(pool).await?;
    if live {
        sqlx::query("select app.settle_usage('provider_cost_micros', $1, 'settled', null)").bind(job.id.to_string()).execute(&mut *tx).await?;
    }
    match checked {
        Ok(text) => {
            sqlx::query("update app.recommendations set explanation = $2, explanation_source = 'model' where id = $1")
                .bind(id)
                .bind(text)
                .execute(&mut *tx)
                .await?;
            job.succeed(tx).await
        }
        Err(reason) => {
            sqlx::query("select app.finish_job('failed', 'explanation_rejected', $1)")
                .bind(format!("The model's answer was rejected: {reason}. The standard text is kept."))
                .execute(&mut *tx)
                .await?;
            Ok(tx.commit().await?)
        }
    }
}

fn check(reply: &str) -> Result<&'static str, String> {
    let reply: Value = serde_json::from_str(reply.trim()).map_err(|_| "it is not the requested JSON")?;
    let name = reply["cause"].as_str().ok_or("it names no cause")?;
    CAUSES.iter().find(|(known, _)| *known == name).map(|(_, text)| *text).ok_or_else(|| "it names a cause that is not on the list".into())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn only_a_listed_cause_is_kept_and_none_of_the_models_own_words() {
        assert_eq!(check(r#"{"cause": "query_mix", "text": "Clicks rose by ten."}"#).unwrap(), CAUSES[1].1);
        for reply in [r#"{"cause": "Clicks tripled due to the title"}"#, r#"{"cause": 3}"#, "{}", "Clicks fell."] {
            assert!(check(reply).is_err(), "{reply}");
        }
    }
}
