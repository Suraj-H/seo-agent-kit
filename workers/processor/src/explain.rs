//! Optional model wording for a recommendation. The template text stays unless every check passes.
use crate::config::Config;
use crate::error::{JobError, JobResult, over_limit};
use crate::http::{self, Reply};
use crate::lease::Job;
use crate::providers;
use reqwest::Client;
use serde_json::{Map, Value, json};
use sqlx::PgPool;
use uuid::Uuid;

const MODEL: &str = "claude-haiku-5-5";

pub async fn run(config: &Config, client: &Client, pool: &PgPool, job: &Job) -> JobResult {
    let id: Option<Uuid> = job.payload.get("recommendationId").and_then(Value::as_str).and_then(|v| v.parse().ok());
    let live = job.payload.get("transport").and_then(Value::as_str) == Some("live");
    if live != config.live || (live && !(config.paid_calls && config.approved_modes.iter().any(|m| m == "anthropic/explanation"))) {
        return Err(JobError::permanent("not_approved", "Model wording is not approved in this environment."));
    }
    let mut tx = job.begin(pool).await?;
    let row: Option<(String, Value)> = sqlx::query_as("select rule, facts from app.recommendations where id = $1").bind(id).fetch_optional(&mut *tx).await?;
    tx.commit().await?;
    let Some((rule, facts)) = row else { return Err(JobError::permanent("bad_job", "The recommendation no longer exists.")) };
    let facts = facts.as_object().cloned().unwrap_or_default();

    let key = if live { std::env::var("ANTHROPIC_API_KEY").unwrap_or_default() } else { "fixture-key".into() };
    if key.is_empty() {
        return Err(JobError::permanent("missing_key", "ANTHROPIC_API_KEY is not set."));
    }
    // Page addresses and other outside text are not sent. Only fact names, directions and the rule are.
    let names: Vec<&String> = facts.keys().collect();
    let prompt = format!(
        "Rule: {rule}. Facts: {}. Write two short sentences for an editor: what was observed, and one other possible cause. \
         Refer to a value only as {{{{factName}}}}. Never write a digit or a number word. Do not claim a cause. \
         Reply with JSON only: {{\"text\": string, \"directions\": {{factName: \"up\" | \"down\" | \"flat\"}}}}.",
        json!({"names": names, "directions": directions(&facts)})
    );
    let request = providers::anthropic_request(client, &config.endpoints.anthropic, &key)
        .header("x-fixture-set", "explanation")
        .json(&json!({"model": MODEL, "max_tokens": 400, "messages": [{"role": "user", "content": prompt}]}));
    if live {
        let mut tx = job.begin(pool).await?;
        let sent = sqlx::query("select app.dispatch_spend($1, $2)").bind(job.id.to_string()).bind(config.daily_cap_micros).execute(&mut *tx).await;
        sent.map_err(over_limit)?;
        tx.commit().await?;
    }
    let body = match http::send(request).await {
        Reply::Json(status, body) if status.is_success() => body,
        Reply::Json(status, _) if status.is_client_error() => {
            return Err(JobError::permanent("provider_rejected", "The provider rejected the request. The standard text is kept."));
        }
        Reply::NotSent => return Err(JobError::permanent("provider_unreachable", "The provider could not be reached. The standard text is kept.")),
        _ => return Err(JobError::Uncertain { message: "The provider did not confirm the result. The standard text is kept.".into() }),
    };
    let checked = providers::parse("anthropic", &body).and_then(|answer| check(&answer.text, &facts));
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
                .bind(format!("The model text was rejected: {reason}. The standard text is kept."))
                .execute(&mut *tx)
                .await?;
            Ok(tx.commit().await?)
        }
    }
}

/// Facts named previousX and currentX give X a direction.
fn directions(facts: &Map<String, Value>) -> Map<String, Value> {
    facts
        .iter()
        .filter_map(|(name, now)| {
            let base = name.strip_prefix("current")?;
            let (now, before) = (now.as_f64()?, facts.get(&format!("previous{base}"))?.as_f64()?);
            let word = if now > before {
                "up"
            } else if now < before {
                "down"
            } else {
                "flat"
            };
            Some((name.clone(), json!(word)))
        })
        .collect()
}

pub fn check(reply: &str, facts: &Map<String, Value>) -> Result<String, String> {
    let reply: Value = serde_json::from_str(reply.trim()).map_err(|_| "it is not the requested JSON")?;
    let text = reply["text"].as_str().filter(|t| (20..=600).contains(&t.len())).ok_or("it has no usable text")?;
    let truth = directions(facts);
    let claimed = reply["directions"].as_object().ok_or("it has no directions")?;
    if let Some((name, _)) = claimed.iter().find(|(name, value)| truth.get(*name) != Some(value)) {
        return Err(format!("it contradicts the recorded direction of {name}"));
    }
    let mut plain = String::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once("{{") {
        let (name, tail) = after.split_once("}}").ok_or("it has a broken reference")?;
        if !facts.contains_key(name) {
            return Err("it refers to a fact that does not exist".into());
        }
        plain.push_str(before);
        rest = tail;
    }
    plain.push_str(rest);
    if plain.chars().any(char::is_numeric) {
        return Err("it contains a number that is not a recorded fact".into());
    }
    let words: Vec<String> = plain.to_lowercase().split(|c: char| !c.is_alphabetic()).map(String::from).collect();
    let banned =
        ["hundred", "thousand", "million", "half", "double", "doubled", "percent", "twice", "because", "caused", "proves", "guarantee", "http", "https"];
    if let Some(word) = banned.iter().find(|b| words.iter().any(|w| w == *b)) {
        return Err(format!("it uses the word \u{201c}{word}\u{201d}"));
    }
    // The prose must not say the opposite of every recorded direction.
    let says = |list: &[&str]| list.iter().any(|w| words.iter().any(|x| x == w));
    let has = |d: &str| truth.values().any(|v| v == d);
    if (says(&["rose", "grew", "increased", "gained", "higher"]) && !has("up"))
        || (says(&["fell", "dropped", "declined", "decreased", "lost", "lower"]) && !has("down"))
    {
        return Err("it describes a change that the facts do not show".into());
    }
    Ok(text.to_string())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn facts() -> Map<String, Value> {
        json!({"previousClicks": 100, "currentClicks": 70, "previousImpressions": 1000, "currentImpressions": 1000}).as_object().cloned().unwrap()
    }
    fn reply(text: &str, clicks: &str) -> String {
        json!({"text": text, "directions": {"currentClicks": clicks}}).to_string()
    }

    #[test]
    fn accepts_text_that_only_points_at_facts() {
        assert!(check(&reply("Clicks fell from {{previousClicks}} to {{currentClicks}}. The mix of searches may differ.", "down"), &facts()).is_ok());
    }

    #[test]
    fn rejects_numbers_unknown_facts_and_contradictions() {
        for (text, direction) in [
            ("Clicks fell by 45 since the last period. Demand may differ.", "down"),
            ("Clicks fell by half since the last period. Demand may differ.", "down"),
            ("Clicks fell to {{sessions}} in this period. Demand may differ.", "down"),
            ("Clicks moved to {{currentClicks}} in this period.", "up"),
            ("Clicks grew to {{currentClicks}} in this period.", "down"),
            ("Clicks fell because the title is weak on this page.", "down"),
        ] {
            assert!(check(&reply(text, direction), &facts()).is_err(), "{text}");
        }
        assert!(check("Clicks fell.", &facts()).is_err());
    }
}
