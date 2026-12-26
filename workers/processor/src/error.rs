use std::fmt;

/// How a job ends when it does not succeed. The code and message are stored and shown to users,
/// so they never contain tokens, headers or response bodies.
#[derive(Debug)]
pub enum JobError {
    /// Trying again cannot help.
    Permanent {
        code: &'static str,
        message: String,
    },
    /// Safe to repeat, after at least this many seconds.
    Retry {
        code: &'static str,
        message: String,
        after: u32,
    },
    /// A paid request may have been accepted. A person must reconcile it.
    Uncertain {
        message: String,
    },
    Database(sqlx::Error),
}

impl JobError {
    pub fn permanent(code: &'static str, message: impl Into<String>) -> Self {
        Self::Permanent { code, message: message.into() }
    }
    pub fn retry(code: &'static str, message: impl Into<String>, after: u32) -> Self {
        Self::Retry { code, message: message.into(), after }
    }
}

impl From<sqlx::Error> for JobError {
    fn from(error: sqlx::Error) -> Self {
        Self::Database(error)
    }
}

impl fmt::Display for JobError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Permanent { code, message } | Self::Retry { code, message, .. } => write!(f, "{code}: {message}"),
            Self::Uncertain { message } => write!(f, "uncertain: {message}"),
            Self::Database(error) => write!(f, "database: {error}"),
        }
    }
}

/// A paid request that would pass the platform's daily limit or the plan's monthly limit is not sent.
pub fn over_limit(error: sqlx::Error) -> JobError {
    match error.as_database_error().and_then(|e| e.code()).as_deref() {
        Some("SAK06") => JobError::permanent("cost_limit", "The limit for paid calls is reached. Nothing was sent."),
        _ => error.into(),
    }
}

pub type JobResult<T = ()> = Result<T, JobError>;
