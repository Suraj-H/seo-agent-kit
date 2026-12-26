mod brands;
mod config;
mod crypto;
mod error;
mod explain;
mod google;
mod http;
mod import;
mod lease;
mod observe;
mod providers;
mod snapshot;

use config::Config;
use error::{JobError, JobResult};
use lease::Job;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Semaphore, watch};
use tokio::task::JoinSet;
use tokio::time::{Instant, sleep};

const LEASE_SECONDS: i32 = 60;
const CONCURRENCY: usize = 4;
const IDLE_WAIT: Duration = Duration::from_millis(500);

struct Worker {
    pool: PgPool,
    config: Config,
    client: reqwest::Client,
    name: String,
}

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt().json().with_target(false).init();
    match start().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            tracing::error!(message);
            ExitCode::FAILURE
        }
    }
}

async fn start() -> Result<(), String> {
    let config = Config::from_env()?;
    let pool = PgPoolOptions::new()
        .max_connections(u32::try_from(CONCURRENCY * 2).unwrap_or(8))
        .acquire_timeout(Duration::from_secs(10))
        .connect(&config.database_url)
        .await
        .map_err(|e| format!("The worker could not connect to the database: {e}"))?;
    let client = http::client().map_err(|e| format!("The HTTP client could not start: {e}"))?;
    let worker = Arc::new(Worker { pool, config, client, name: format!("processor-{}", std::process::id()) });
    let (stop, stopping) = watch::channel(false);
    tokio::spawn(async move {
        wait_for_signal().await;
        let _ = stop.send(true);
    });
    tracing::info!(worker = worker.name, live = worker.config.live, "worker ready");
    work(&worker, stopping).await;
    tracing::info!("worker stopped");
    Ok(())
}

async fn wait_for_signal() {
    use tokio::signal::unix::{SignalKind, signal};
    match signal(SignalKind::terminate()) {
        Ok(mut terminate) => {
            tokio::select! { _ = terminate.recv() => {}, _ = tokio::signal::ctrl_c() => {} }
        }
        Err(_) => {
            let _ = tokio::signal::ctrl_c().await;
        }
    }
}

/// Claims jobs until asked to stop, then lets running jobs finish.
async fn work(worker: &Arc<Worker>, mut stopping: watch::Receiver<bool>) {
    let slots = Arc::new(Semaphore::new(CONCURRENCY));
    let mut running = JoinSet::new();
    let mut next_cleanup = Instant::now();
    while !*stopping.borrow() {
        while running.try_join_next().is_some() {}
        if Instant::now() >= next_cleanup {
            next_cleanup = Instant::now() + Duration::from_secs(3600);
            match sqlx::query_scalar::<_, serde_json::Value>("select app.apply_retention()").fetch_one(&worker.pool).await {
                Ok(removed) => tracing::info!(%removed, "retention applied"),
                Err(error) => tracing::error!(%error, "retention failed"),
            }
            match sqlx::query_scalar::<_, i32>("select app.queue_due_syncs()").fetch_one(&worker.pool).await {
                Ok(queued) => tracing::info!(queued, "weekly syncs queued"),
                Err(error) => tracing::error!(%error, "could not queue weekly syncs"),
            }
        }
        let Ok(slot) = Arc::clone(&slots).acquire_owned().await else { break };
        // The stop signal can arrive while every slot is busy.
        if *stopping.borrow() {
            break;
        }
        let wait = match lease::claim(&worker.pool, &worker.name, LEASE_SECONDS).await {
            Ok(Some(job)) => {
                let worker = Arc::clone(worker);
                running.spawn(async move {
                    handle(&worker, &job).await;
                    drop(slot);
                });
                continue;
            }
            Ok(None) => IDLE_WAIT,
            Err(error) => {
                tracing::error!(%error, "could not claim a job");
                Duration::from_secs(5)
            }
        };
        tokio::select! { () = sleep(wait) => {}, _ = stopping.changed() => {} }
    }
    while running.join_next().await.is_some() {}
}

async fn handle(worker: &Worker, job: &Job) {
    let started = Instant::now();
    // The job is dropped at its next await point if the lease cannot be kept.
    let result = tokio::select! {
        result = dispatch(worker, job) => Some(result),
        () = keep_lease(worker, job) => None,
    };
    let ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    match result {
        Some(Ok(())) => tracing::info!(job = %job.id, kind = job.kind, ms, "job finished"),
        None => tracing::warn!(job = %job.id, kind = job.kind, "lease lost, work discarded"),
        Some(Err(error)) if lease_lost(&error) => tracing::warn!(job = %job.id, kind = job.kind, "lease lost, work discarded"),
        Some(Err(error)) => {
            tracing::warn!(job = %job.id, kind = job.kind, attempt = job.attempts, ms, %error, "job did not succeed");
            if let Err(error) = job.record_failure(&worker.pool, &error).await.map_err(JobError::from) {
                if lease_lost(&error) {
                    return tracing::warn!(job = %job.id, kind = job.kind, "lease lost, work discarded");
                }
                tracing::error!(job = %job.id, %error, "could not record the failure; the lease will expire");
            }
        }
    }
}

fn lease_lost(error: &JobError) -> bool {
    matches!(error, JobError::Database(e) if e.as_database_error().and_then(|d| d.code()).as_deref() == Some("SAK04"))
}

async fn keep_lease(worker: &Worker, job: &Job) {
    loop {
        sleep(Duration::from_secs(u64::from(LEASE_SECONDS.unsigned_abs() / 3))).await;
        match job.extend(&worker.pool, LEASE_SECONDS).await {
            Ok(true) => {}
            Ok(false) => return,
            // One failed renewal is not fatal. The lease still has two thirds of its time left.
            Err(error) => tracing::warn!(job = %job.id, %error, "could not renew the lease"),
        }
    }
}

async fn dispatch(worker: &Worker, job: &Job) -> JobResult {
    let Worker { pool, config, client, .. } = worker;
    match job.kind.as_str() {
        "import" => import::run(pool, job).await,
        "inspect_snapshot" => snapshot::run(pool, job).await,
        "google_properties" | "google_sync" => google::run(config, client, pool, job).await,
        "geo_observe" => observe::run(config, client, pool, job).await,
        "explain" => explain::run(config, client, pool, job).await,
        "delete_project" => {
            let mut tx = job.begin(pool).await?;
            // One statement removes everything. A large project needs longer than the normal limit.
            sqlx::query("set local statement_timeout = 0").execute(&mut *tx).await?;
            sqlx::query("select app.purge_project()").execute(&mut *tx).await?;
            Ok(tx.commit().await?)
        }
        _ => Err(JobError::permanent("unknown_job", "This worker version does not know the job type.")),
    }
}
