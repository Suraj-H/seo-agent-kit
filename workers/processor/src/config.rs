use std::env;

pub struct Config {
    pub database_url: String,
    pub endpoints: Endpoints,
    pub token_key: [u8; 32],
    pub google_client_id: String,
    pub google_client_secret: String,
    pub live: bool,
    /// How imported Google rows are marked. Real rows must never look synthetic, or the other way round.
    pub data_label: &'static str,
    pub paid_calls: bool,
    pub approved_modes: Vec<String>,
    pub daily_cap_micros: i64,
}

/// Fixture mode sends the same requests to one local address. Live mode uses fixed vendor addresses.
pub struct Endpoints {
    pub google_token: String,
    pub search_console: String,
    pub analytics_admin: String,
    pub analytics_data: String,
    pub openai: String,
    pub anthropic: String,
    pub gemini: String,
    pub perplexity: String,
}

impl Endpoints {
    fn live() -> Self {
        Self {
            google_token: "https://oauth2.googleapis.com/token".into(),
            search_console: "https://www.googleapis.com/webmasters/v3".into(),
            analytics_admin: "https://analyticsadmin.googleapis.com/v1beta".into(),
            analytics_data: "https://analyticsdata.googleapis.com/v1beta".into(),
            openai: "https://api.openai.com/v1".into(),
            anthropic: "https://api.anthropic.com/v1".into(),
            gemini: "https://generativelanguage.googleapis.com/v1beta".into(),
            perplexity: "https://api.perplexity.ai/v1".into(),
        }
    }
    fn fixture(base: &str) -> Self {
        Self {
            google_token: format!("{base}/google/token"),
            search_console: format!("{base}/google/webmasters/v3"),
            analytics_admin: format!("{base}/google/admin"),
            analytics_data: format!("{base}/google/data"),
            openai: format!("{base}/openai/v1"),
            anthropic: format!("{base}/anthropic/v1"),
            gemini: format!("{base}/gemini/v1beta"),
            perplexity: format!("{base}/perplexity/v1"),
        }
    }
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let need = |name: &str| env::var(name).ok().filter(|v| !v.is_empty()).ok_or(format!("{name} is not set"));
        let live = match need("INTEGRATION_MODE")?.as_str() {
            "live" => true,
            "fixture" if need("APP_ENV")? == "production" => return Err("Fixture mode is not allowed in production".into()),
            "fixture" => false,
            _ => return Err("INTEGRATION_MODE must be fixture or live".into()),
        };
        let endpoints = if live {
            Endpoints::live()
        } else {
            let base = need("FIXTURE_URL")?;
            let host = url::Url::parse(&base).ok().and_then(|u| u.host_str().map(String::from));
            if host.as_deref() != Some("127.0.0.1") {
                return Err("FIXTURE_URL must point to 127.0.0.1".into());
            }
            Endpoints::fixture(&base)
        };
        let paid_calls = env::var("ALLOW_PAID_CALLS").is_ok_and(|v| v == "true");
        let cap: f64 = env::var("GLOBAL_DAILY_COST_CAP_USD").ok().and_then(|v| v.parse().ok()).unwrap_or(0.0);
        Ok(Self {
            database_url: with_password(&need("WORKER_DATABASE_URL")?, env::var("WORKER_DATABASE_PASSWORD").ok().as_deref())?,
            endpoints,
            token_key: decode_key(&need("TOKEN_KEY")?).ok_or("TOKEN_KEY must be 32 bytes in base64")?,
            google_client_id: if live { need("GOOGLE_CLIENT_ID")? } else { "fixture-client".into() },
            google_client_secret: if live { need("GOOGLE_CLIENT_SECRET")? } else { "fixture-secret".into() },
            live,
            // The local Google link (scripts/google-readonly.ts) stands in the fixtures' place but gives real rows.
            data_label: if live || env::var("FIXTURE_IS_REAL_GOOGLE").is_ok_and(|v| v == "true") { "AUTHORISED" } else { "SYNTHETIC" },
            paid_calls,
            approved_modes: env::var("APPROVED_PROVIDER_MODES").unwrap_or_default().split(',').map(|s| s.trim().to_string()).collect(),
            #[allow(clippy::cast_possible_truncation)]
            daily_cap_micros: (cap.clamp(0.0, 1_000_000.0) * 1_000_000.0) as i64,
        })
    }
}

/// The platform can inject the password apart from the address.
fn with_password(address: &str, password: Option<&str>) -> Result<String, String> {
    let Some(password) = password.filter(|p| !p.is_empty()) else { return Ok(address.into()) };
    let mut url = url::Url::parse(address).map_err(|_| "WORKER_DATABASE_URL is not valid")?;
    url.set_password(Some(password)).map_err(|()| "WORKER_DATABASE_URL cannot take a password")?;
    Ok(url.into())
}

fn decode_key(text: &str) -> Option<[u8; 32]> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.decode(text).ok()?.try_into().ok()
}
