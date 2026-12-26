use crate::error::{JobError, JobResult};
use serde_json::Value;
use sqlx::{FromRow, PgPool, Postgres, Transaction};
use uuid::Uuid;

#[derive(Debug, Clone, FromRow)]
pub struct Job {
    pub organization_id: Uuid,
    pub project_id: Uuid,
    pub id: Uuid,
    pub kind: String,
    pub payload: Value,
    pub attempts: i32,
    pub lease_generation: i64,
    pub connection_id: Option<Uuid>,
}

pub async fn claim(pool: &PgPool, worker: &str, lease_seconds: i32) -> sqlx::Result<Option<Job>> {
    sqlx::query_as(
        "select organization_id, project_id, id, kind, payload, attempts, lease_generation, connection_id
         from app.claim_job($1, $2) where id is not null",
    )
    .bind(worker)
    .bind(lease_seconds)
    .fetch_optional(pool)
    .await
}

impl Job {
    /// Opens a transaction that can see only this job's project, and only while the lease is live.
    pub async fn begin(&self, pool: &PgPool) -> sqlx::Result<Transaction<'static, Postgres>> {
        let mut tx = pool.begin().await?;
        sqlx::query("select set_config('app.job_id', $1, true), set_config('app.job_generation', $2, true)")
            .bind(self.id.to_string())
            .bind(self.lease_generation.to_string())
            .execute(&mut *tx)
            .await?;
        Ok(tx)
    }

    pub async fn extend(&self, pool: &PgPool, lease_seconds: i32) -> sqlx::Result<bool> {
        let mut tx = self.begin(pool).await?;
        let alive = sqlx::query_scalar("select app.extend_lease($1)").bind(lease_seconds).fetch_one(&mut *tx).await?;
        tx.commit().await?;
        Ok(alive)
    }

    /// Commits the results and the job state together. A lost lease raises, so nothing is written.
    pub async fn succeed(&self, mut tx: Transaction<'static, Postgres>) -> JobResult {
        sqlx::query("select app.finish_job('succeeded')").execute(&mut *tx).await?;
        Ok(tx.commit().await?)
    }

    pub async fn record_failure(&self, pool: &PgPool, error: &JobError) -> sqlx::Result<()> {
        let backoff = backoff_seconds(self.attempts, self.id);
        let (outcome, code, message, after) = match error {
            JobError::Permanent { code, message } => ("failed", *code, message.clone(), 0),
            JobError::Retry { code, message, after } => ("retry", *code, message.clone(), (*after).max(backoff)),
            JobError::Uncertain { message } => ("needs_reconciliation", "uncertain_charge", message.clone(), 0),
            JobError::Database(_) => ("retry", "database", "The database refused the change. The worker will try again.".into(), backoff),
        };
        let mut tx = self.begin(pool).await?;
        sqlx::query("select app.finish_job($1, $2, $3, $4)")
            .bind(outcome)
            .bind(code)
            .bind(message)
            .bind(i32::try_from(after).unwrap_or(i32::MAX))
            .execute(&mut *tx)
            .await?;
        tx.commit().await
    }
}

/// 10s, 20s, 40s … up to one hour, plus up to 25% that differs per job so retries spread out.
fn backoff_seconds(attempts: i32, id: Uuid) -> u32 {
    let base = 10u32.saturating_mul(2u32.saturating_pow(u32::try_from(attempts.max(1) - 1).unwrap_or(0))).min(3600);
    base + base * u32::from(id.as_bytes()[15]) / 1024
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_grows_and_stays_bounded() {
        let id = Uuid::from_bytes([255; 16]);
        assert_eq!(backoff_seconds(1, Uuid::nil()), 10);
        assert_eq!(backoff_seconds(3, Uuid::nil()), 40);
        assert!(backoff_seconds(30, id) <= 4500);
        assert!(backoff_seconds(1, id) > backoff_seconds(1, Uuid::nil()));
    }
}
