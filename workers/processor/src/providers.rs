//! Requests and response parsing for each AI provider. Parsing is pure, so fixtures test it directly.
//! Field names were checked against the providers' documents on 26 December 2026.
use crate::config::{Config, Endpoints};
use reqwest::{Client, RequestBuilder};
use serde_json::{Value, json};
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Search {
    Completed,
    NotRun,
    Failed,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Source {
    pub url: String,
    pub title: Option<String>,
    pub domain: String,
    pub cited: bool,
}

#[derive(Debug, Default)]
pub struct Answer {
    pub model: Option<String>,
    pub request_id: Option<String>,
    pub text: String,
    pub search: Option<Search>,
    pub sources: Vec<Source>,
    pub usage: Value,
    pub cost_micros: Option<i64>,
    /// The search found pages, but the answer does not show which of them it cites.
    pub citations_unclear: bool,
    /// Why a delivered response cannot count, such as a cut-off answer.
    pub exclusion: Option<String>,
}

impl Answer {
    fn add(&mut self, url: Option<&str>, title: Option<&str>, cited: bool) {
        let Some(url) = url else { return };
        let Some(domain) = Url::parse(url).ok().filter(|u| matches!(u.scheme(), "http" | "https")).and_then(|u| u.host_str().map(domain_of)) else { return };
        if url.len() <= 4000 && !self.sources.iter().any(|s| s.url == url && s.cited == cited) {
            self.sources.push(Source { url: url.into(), title: title.map(|t| t.chars().take(300).collect()), domain, cited });
        }
    }
}

pub fn domain_of(host: &str) -> String {
    let host = host.to_lowercase();
    host.strip_prefix("www.").unwrap_or(&host).to_string()
}

pub struct Ask<'a> {
    pub provider: &'a str,
    pub mode: &'a str,
    pub model: &'a str,
    pub prompt: &'a str,
    pub locale: &'a str,
}

/// Returns None when the mode has no adapter. There is deliberately none for Gemini with search grounding.
pub fn request(client: &Client, config: &Config, ask: &Ask<'_>) -> Option<Result<RequestBuilder, String>> {
    let Endpoints { openai, anthropic, gemini, perplexity, .. } = &config.endpoints;
    let country = ask.locale.split('-').nth(1).unwrap_or("US");
    let key = |name: &str| {
        if config.live { std::env::var(name).ok().filter(|k| !k.is_empty()).ok_or(format!("{name} is not set")) } else { Ok("fixture-key".into()) }
    };
    let build = |name: &str, make: &dyn Fn(String) -> RequestBuilder| Some(key(name).map(make));
    match (ask.provider, ask.mode) {
        ("openai", "responses_web_search") => build("OPENAI_API_KEY", &|k| {
            client.post(format!("{openai}/responses")).bearer_auth(k).json(&json!({
                "model": ask.model, "input": ask.prompt, "store": false, "max_output_tokens": 4000,
                "tools": [{"type": "web_search", "user_location": {"type": "approximate", "country": country}}],
                "tool_choice": "required", "include": ["web_search_call.action.sources"],
            }))
        }),
        ("anthropic", "messages_web_search") => build("ANTHROPIC_API_KEY", &|k| {
            anthropic_request(client, anthropic, &k).json(&json!({
                "model": ask.model, "max_tokens": 4000, "messages": [{"role": "user", "content": ask.prompt}],
                "tools": [{"type": "web_search_20260318", "name": "web_search", "max_uses": 3, "allowed_callers": ["direct"],
                    "user_location": {"type": "approximate", "country": country}}],
            }))
        }),
        ("google", "gemini_direct") => build("GEMINI_API_KEY", &|k| {
            client
                .post(format!("{gemini}/models/{}:generateContent", ask.model))
                .header("x-goog-api-key", k)
                .json(&json!({"contents": [{"role": "user", "parts": [{"text": ask.prompt}]}], "generationConfig": {"maxOutputTokens": 4000}}))
        }),
        ("perplexity", "agent_api") => build("PERPLEXITY_API_KEY", &|k| {
            client.post(format!("{perplexity}/agent")).bearer_auth(k).json(&json!({
                "model": ask.model, "input": ask.prompt, "max_steps": 3, "max_output_tokens": 4000,
                "tools": [{"type": "web_search", "max_results": 10, "user_location": {"country": country}}],
            }))
        }),
        _ => None,
    }
}

pub fn anthropic_request(client: &Client, base: &str, key: &str) -> RequestBuilder {
    client.post(format!("{base}/messages")).header("x-api-key", key).header("anthropic-version", "2026-10-21")
}

pub fn needs_search(mode: &str) -> bool {
    mode != "gemini_direct"
}

pub fn parse(provider: &str, body: &Value) -> Result<Answer, String> {
    match provider {
        "openai" => openai(body),
        "anthropic" => anthropic(body),
        "google" => gemini(body),
        "perplexity" => perplexity(body),
        _ => Err("unknown provider".into()),
    }
}

fn text(value: &Value) -> Option<String> {
    value.as_str().map(String::from)
}
fn items<'a>(value: &'a Value, field: &str) -> impl Iterator<Item = &'a Value> {
    value[field].as_array().into_iter().flatten()
}

fn openai(body: &Value) -> Result<Answer, String> {
    if !body["output"].is_array() {
        return Err("the response has no output list".into());
    }
    let mut answer =
        Answer { model: text(&body["model"]), request_id: text(&body["id"]), usage: body["usage"].clone(), search: Some(Search::NotRun), ..Answer::default() };
    for item in items(body, "output") {
        match item["type"].as_str() {
            Some("web_search_call") => {
                if item["status"] == "completed" {
                    answer.search = Some(Search::Completed);
                } else if answer.search != Some(Search::Completed) {
                    answer.search = Some(Search::Failed);
                }
                for source in items(&item["action"], "sources") {
                    answer.add(source["url"].as_str(), source["title"].as_str(), false);
                }
            }
            Some("message") => {
                for part in items(item, "content") {
                    if part["type"] == "output_text" {
                        answer.text.push_str(part["text"].as_str().unwrap_or_default());
                        for note in items(part, "annotations").filter(|n| n["type"] == "url_citation") {
                            answer.add(note["url"].as_str(), note["title"].as_str(), true);
                        }
                    } else if part["type"] == "refusal" {
                        answer.exclusion = Some("The model declined to answer.".into());
                    }
                }
            }
            _ => {}
        }
    }
    match body["status"].as_str() {
        Some("completed") | None => {}
        Some(other) => answer.exclusion = Some(format!("The response ended as {other}.")),
    }
    Ok(answer)
}

fn anthropic(body: &Value) -> Result<Answer, String> {
    if !body["content"].is_array() {
        return Err("the response has no content list".into());
    }
    let mut answer =
        Answer { model: text(&body["model"]), request_id: text(&body["id"]), usage: body["usage"].clone(), search: Some(Search::NotRun), ..Answer::default() };
    for block in items(body, "content") {
        match block["type"].as_str() {
            Some("text") => {
                answer.text.push_str(block["text"].as_str().unwrap_or_default());
                for note in items(block, "citations").filter(|n| n["type"] == "web_search_result_location") {
                    answer.add(note["url"].as_str(), note["title"].as_str(), true);
                }
            }
            // A failed search arrives inside HTTP 200 as an error object where the list would be.
            Some("web_search_tool_result") => {
                if block["content"].is_array() {
                    answer.search = Some(Search::Completed);
                    for result in items(block, "content") {
                        answer.add(result["url"].as_str(), result["title"].as_str(), false);
                    }
                } else if answer.search != Some(Search::Completed) {
                    answer.search = Some(Search::Failed);
                }
            }
            _ => {}
        }
    }
    match body["stop_reason"].as_str() {
        Some("end_turn" | "stop_sequence") => {}
        other => answer.exclusion = Some(format!("The answer is not complete ({}).", other.unwrap_or("no stop reason"))),
    }
    Ok(answer)
}

fn gemini(body: &Value) -> Result<Answer, String> {
    let mut answer =
        Answer { model: text(&body["modelVersion"]), request_id: text(&body["responseId"]), usage: body["usageMetadata"].clone(), ..Answer::default() };
    if let Some(reason) = body.pointer("/promptFeedback/blockReason").and_then(Value::as_str) {
        answer.exclusion = Some(format!("The prompt was blocked ({reason})."));
        return Ok(answer);
    }
    let candidate = body.pointer("/candidates/0").ok_or("the response has no candidate")?;
    for part in items(&candidate["content"], "parts").filter(|p| p["thought"] != true) {
        answer.text.push_str(part["text"].as_str().unwrap_or_default());
    }
    if candidate["finishReason"] != "STOP" {
        answer.exclusion = Some(format!("The answer is not complete ({}).", candidate["finishReason"].as_str().unwrap_or("no finish reason")));
    }
    Ok(answer)
}

fn perplexity(body: &Value) -> Result<Answer, String> {
    if !body["output"].is_array() {
        return Err("the response has no output list".into());
    }
    let mut answer =
        Answer { model: text(&body["model"]), request_id: text(&body["id"]), usage: body["usage"].clone(), search: Some(Search::NotRun), ..Answer::default() };
    let mut found: Vec<(u64, &Value)> = Vec::new();
    for item in items(body, "output") {
        match item["type"].as_str() {
            Some("search_results") => {
                answer.search = Some(Search::Completed);
                for result in items(item, "results") {
                    answer.add(result["url"].as_str(), result["title"].as_str(), false);
                    if let Some(id) = result["id"].as_u64() {
                        found.push((id, result));
                    }
                }
            }
            Some("message") => {
                for part in items(item, "content").filter(|p| p["type"] == "output_text") {
                    answer.text.push_str(part["text"].as_str().unwrap_or_default());
                }
            }
            _ => {}
        }
    }
    // Citations are [n] or [web:n] markers that point at result ids. A marker without a result cites nothing.
    let marks = answer.text.clone();
    let markers = marks.split('[').skip(1).filter_map(|rest| rest.split_once(']')).filter_map(|(n, _)| n.trim_start_matches("web:").parse::<u64>().ok());
    answer.citations_unclear = !found.is_empty() && markers.clone().next().is_none();
    for marker in markers {
        if let Some((_, result)) = found.iter().find(|(id, _)| *id == marker) {
            answer.add(result["url"].as_str(), result["title"].as_str(), true);
        }
    }
    #[allow(clippy::cast_possible_truncation)]
    if body.pointer("/usage/cost/currency").and_then(Value::as_str) == Some("USD") {
        answer.cost_micros = body.pointer("/usage/cost/total_cost").and_then(Value::as_f64).filter(|c| (0.0..1e6).contains(c)).map(|c| (c * 1e6).ceil() as i64);
    }
    match body["status"].as_str() {
        Some("completed") => {}
        other => answer.exclusion = Some(format!("The response ended as {}.", other.unwrap_or("unknown"))),
    }
    Ok(answer)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    const ALL: [&str; 4] = ["openai", "anthropic", "google", "perplexity"];

    #[test]
    fn an_unreadable_reply_is_an_error_for_every_provider() {
        for provider in ALL {
            assert!(parse(provider, &json!({"unexpected": true})).is_err(), "{provider}");
        }
    }

    #[test]
    fn a_cut_off_answer_never_counts() {
        let replies = [
            json!({"status": "incomplete", "output": [{"type": "message", "content": [{"type": "output_text", "text": "Half an"}]}]}),
            json!({"stop_reason": "max_tokens", "content": [{"type": "text", "text": "Half an"}]}),
            json!({"candidates": [{"finishReason": "MAX_TOKENS", "content": {"parts": [{"text": "Half an"}]}}]}),
            json!({"status": "incomplete", "output": [{"type": "message", "content": [{"type": "output_text", "text": "Half an"}]}]}),
        ];
        for (provider, reply) in ALL.iter().zip(replies) {
            assert!(parse(provider, &reply).unwrap().exclusion.is_some(), "{provider}");
        }
        assert!(parse("anthropic", &json!({"stop_reason": "pause_turn", "content": []})).unwrap().exclusion.is_some());
    }

    #[test]
    fn an_answer_without_a_search_says_so() {
        for (provider, reply) in [
            ("openai", json!({"status": "completed", "output": [{"type": "message", "content": [{"type": "output_text", "text": "Hi"}]}]})),
            ("anthropic", json!({"stop_reason": "end_turn", "content": [{"type": "text", "text": "Hi"}]})),
            ("perplexity", json!({"status": "completed", "output": [{"type": "message", "content": [{"type": "output_text", "text": "Hi"}]}]})),
        ] {
            assert_eq!(parse(provider, &reply).unwrap().search, Some(Search::NotRun), "{provider}");
        }
    }

    #[test]
    fn perplexity_markers_are_read_in_both_forms_and_unclear_without_any() {
        let ask = |text: &str| {
            let results = json!([{"id": 1, "url": "https://acme.test/a"}]);
            let output = json!([{"type": "search_results", "results": results}, {"type": "message", "content": [{"type": "output_text", "text": text}]}]);
            let answer = parse("perplexity", &json!({"status": "completed", "output": output})).unwrap();
            (answer.sources.iter().filter(|s| s.cited).count(), answer.citations_unclear)
        };
        assert_eq!(ask("Good [1]."), (1, false));
        assert_eq!(ask("Good [web:1]."), (1, false));
        assert_eq!(ask("Good [9]."), (0, false), "a marker without a result cites nothing");
        assert_eq!(ask("Good."), (0, true));
    }
}
