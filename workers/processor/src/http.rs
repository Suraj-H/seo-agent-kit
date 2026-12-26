use crate::error::{JobError, JobResult};
use reqwest::{Client, RequestBuilder, StatusCode};
use serde_json::Value;
use std::time::Duration;

const MAX_BODY: usize = 20 * 1024 * 1024;

pub fn client() -> reqwest::Result<Client> {
    Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("sak-processor")
        .build()
}

pub enum Reply {
    Json(StatusCode, Value),
    /// The connection was never made, so nothing was accepted.
    NotSent,
    /// The request left but no usable answer came back.
    Unknown,
}

pub async fn send(request: RequestBuilder) -> Reply {
    let mut response = match request.send().await {
        Ok(response) => response,
        Err(error) if error.is_connect() || error.is_builder() => return Reply::NotSent,
        Err(_) => return Reply::Unknown,
    };
    let status = response.status();
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if body.len() + chunk.len() <= MAX_BODY => body.extend_from_slice(&chunk),
            Ok(None) => break,
            _ => return Reply::Unknown,
        }
    }
    match serde_json::from_slice(&body) {
        Ok(json) => Reply::Json(status, json),
        // An error status is a definite answer even when its body is not JSON.
        Err(_) if !status.is_success() => Reply::Json(status, Value::Null),
        Err(_) => Reply::Unknown,
    }
}

/// For free, read-only Google requests. Repeating them is always safe.
pub async fn google(request: RequestBuilder) -> JobResult<Value> {
    match send(request).await {
        Reply::Json(status, json) if status.is_success() => Ok(json),
        Reply::Json(status, json) => Err(google_error(status, &json)),
        Reply::NotSent | Reply::Unknown => Err(JobError::retry("google_unreachable", "Google did not answer.", 30)),
    }
}

fn google_error(status: StatusCode, body: &Value) -> JobError {
    let reason = body.pointer("/error/errors/0/reason").or_else(|| body.pointer("/error/status")).and_then(Value::as_str).unwrap_or_default();
    // Google's token endpoint uses a plain string in "error".
    let oauth = body.get("error").and_then(Value::as_str).unwrap_or_default();
    let quota = ["quotaExceeded", "rateLimitExceeded", "userRateLimitExceeded", "dailyLimitExceeded", "RESOURCE_EXHAUSTED"].contains(&reason);
    if status == StatusCode::TOO_MANY_REQUESTS || quota {
        // Search Console measures load in 10-minute blocks and asks callers to wait 15 minutes.
        return JobError::retry("google_quota", "Google's request limit is reached. The sync will continue later.", 900);
    }
    if status.is_server_error() {
        return JobError::retry("google_unavailable", "Google is temporarily unavailable.", 30);
    }
    // The operator's mistake, such as a changed client secret. The customer's connection is fine and must stay active.
    let disabled = ["accessNotConfigured", "SERVICE_DISABLED"];
    let details = body.pointer("/error/details").and_then(Value::as_array);
    let service_off = disabled.contains(&reason) || details.into_iter().flatten().any(|d| d["reason"].as_str().is_some_and(|r| disabled.contains(&r)));
    if service_off || (!oauth.is_empty() && oauth != "invalid_grant") {
        return JobError::permanent("google_setup", "This app's own Google settings were refused. Your connection is kept. Contact support.");
    }
    if oauth == "invalid_grant" || status == StatusCode::UNAUTHORIZED {
        return JobError::permanent("google_access_revoked", "Google access was revoked or has expired. Connect again.");
    }
    if status == StatusCode::FORBIDDEN {
        return JobError::permanent("google_access_lost", "This Google account can no longer read the property.");
    }
    JobError::permanent("google_refused", format!("Google refused the request (status {}).", status.as_u16()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_lost_customer_access_ends_a_connection() {
        let code = |status: u16, body: Value| match google_error(StatusCode::from_u16(status).unwrap_or_default(), &body) {
            JobError::Permanent { code, .. } | JobError::Retry { code, .. } => code,
            _ => "other",
        };
        assert_eq!(code(401, json!({"error": "invalid_client"})), "google_setup");
        assert_eq!(code(403, json!({"error": {"errors": [{"reason": "accessNotConfigured"}]}})), "google_setup");
        assert_eq!(code(403, json!({"error": {"status": "PERMISSION_DENIED", "details": [{"reason": "SERVICE_DISABLED"}]}})), "google_setup");
        assert_eq!(code(400, json!({"error": "invalid_grant"})), "google_access_revoked");
        assert_eq!(code(403, json!({"error": {"errors": [{"reason": "forbidden"}]}})), "google_access_lost");
        assert_eq!(code(403, json!({"error": {"errors": [{"reason": "quotaExceeded"}]}})), "google_quota");
    }
}
