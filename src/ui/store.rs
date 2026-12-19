//! A panel journal, independent of the dispatch database. Each cursor advances
//! together with its snapshot and the idempotency key of the triggering click.
use std::{
    fs,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

use anyhow::{ensure, Context, Result};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::model::{Flow, View};
use crate::paths::IssueFinderPaths;

pub(super) struct Journal(Connection);

fn fresh_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    format!(
        "wf-{:x}-{:x}-{:x}",
        chrono::Utc::now().timestamp_micros(),
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    )
}

impl Journal {
    pub fn open(paths: &IssueFinderPaths) -> Result<Self> {
        let path = paths.panel_db_path();
        let dir = path.parent().context("missing panel directory")?;
        fs::create_dir_all(dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
        }
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_secs(4))?;
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS flows(
            id TEXT PRIMARY KEY, dispatch_id TEXT UNIQUE, updated INTEGER NOT NULL,
            summary TEXT NOT NULL, state TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS frames(
            flow TEXT NOT NULL, cursor INTEGER NOT NULL, data TEXT NOT NULL,
            PRIMARY KEY(flow,cursor));
        CREATE TABLE IF NOT EXISTS actions(
            key TEXT PRIMARY KEY, digest TEXT NOT NULL, flow TEXT NOT NULL);",
        )?;
        Ok(Self(db))
    }

    fn load(tx: &Transaction<'_>, id: &str) -> Result<Flow> {
        let state: String = tx
            .query_row("SELECT state FROM flows WHERE id=?1", [id], |r| r.get(0))
            .optional()?
            .context("Unknown workflow. Open history to select a task.")?;
        Ok(serde_json::from_str(&state)?)
    }

    fn save(tx: &Transaction<'_>, flow: &mut Flow, before: &View) -> Result<()> {
        let previous = flow.previous.take();
        if let Some(frame) = flow.frame(previous.as_ref().unwrap_or(before)) {
            flow.batches.push(frame);
        }
        for frame in std::mem::take(&mut flow.batches) {
            tx.execute(
                "INSERT INTO frames VALUES (?1,?2,?3)",
                params![flow.meta().id, frame["cursor"].as_i64(), frame.to_string()],
            )?;
        }
        let m = flow.meta();
        let summary = json!({"id":m.id,"title":m.title,"phase":m.phase,"issue":m.issue,
            "busy":m.busy,"mode":m.mode,"updated":m.updated,"runId":m.run_id});
        tx.execute("INSERT INTO flows VALUES(?1,NULLIF(?2,''),?3,?4,?5)
            ON CONFLICT(id) DO UPDATE SET dispatch_id=excluded.dispatch_id, updated=excluded.updated,
            summary=excluded.summary, state=excluded.state",
            params![m.id,m.run_id,m.updated,summary.to_string(),serde_json::to_string(flow)?])?;
        Ok(())
    }

    /// Reserve a user action under a write lock. Do not hold the lock during
    /// GitHub, git or supervisor work. Re-delivery returns the original flow.
    pub fn claim<T>(
        &mut self,
        args: &Value,
        build: impl FnOnce(&mut Flow) -> Result<T>,
    ) -> Result<(Flow, Option<T>)> {
        let key = args["requestId"].as_str().context("requestId required")?;
        ensure!(
            (8..=128).contains(&key.len())
                && key
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_:.".contains(&b)),
            "Invalid requestId"
        );
        let digest = format!("{:x}", Sha256::digest(args.to_string().as_bytes()));
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let existing: Option<(String, String)> = tx
            .query_row("SELECT flow,digest FROM actions WHERE key=?1", [key], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?;
        if let Some((id, previous)) = existing {
            ensure!(
                previous == digest,
                "requestId was already used for another action"
            );
            return Ok((Self::load(&tx, &id)?, None));
        }
        let mut flow = if let Some(id) = args["workflowId"].as_str() {
            let flow = Self::load(&tx, id)?;
            ensure!(
                Some(flow.meta().version) == args["version"].as_i64(),
                "Stale action. Refresh this workflow."
            );
            ensure!(!flow.meta().busy, "An action is already in progress");
            flow
        } else {
            Flow::new(&fresh_id())
        };
        let mut before = flow.view.clone();
        let job = build(&mut flow)?;
        if args["op"] == "retry" {
            let previous = flow.meta().clone();
            let mut retry = Flow::new(&fresh_id());
            retry.task_id = flow.task_id.clone();
            retry.package_id = flow.package_id.clone();
            retry.meta_mut().title = previous.title;
            retry.meta_mut().issue = previous.issue;
            retry.meta_mut().mode = "dispatch".into();
            retry.meta_mut().phase = "reviewed".into();
            retry.meta_mut().workspace = previous.workspace;
            retry.begin_action("retry","重新提请执行",serde_json::json!({"previousWorkflowId":previous.id,"previousRunId":previous.run_id}));
            flow.finish_action(
                "completed",
                serde_json::json!({"nextWorkflowId":retry.meta().id}),
            );
            flow.close(None);
            Self::save(&tx, &mut flow, &before)?;
            before = View::default();
            flow = retry;
        }
        tx.execute(
            "INSERT INTO actions VALUES(?1,?2,?3)",
            params![key, digest, flow.meta().id],
        )?;
        Self::save(&tx, &mut flow, &before)?;
        tx.commit()?;
        Ok((flow, Some(job)))
    }

    pub fn attach(
        &mut self,
        run_id: &str,
        project: impl FnOnce(&mut Flow) -> Result<()>,
    ) -> Result<Flow> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let id: Option<String> = tx
            .query_row("SELECT id FROM flows WHERE dispatch_id=?1", [run_id], |r| {
                r.get(0)
            })
            .optional()?;
        let mut flow = if let Some(id) = id {
            Self::load(&tx, &id)?
        } else {
            let mut f = Flow::new(&fresh_id());
            f.meta_mut().mode = "dispatch".into();
            f.meta_mut().run_id = run_id.to_string();
            f
        };
        let before = flow.view.clone();
        flow.previous = Some(before.clone());
        project(&mut flow)?;
        Self::save(&tx, &mut flow, &before)?;
        tx.commit()?;
        Ok(flow)
    }

    pub fn update<T>(
        &mut self,
        id: &str,
        update: impl FnOnce(&mut Flow) -> Result<T>,
    ) -> Result<(Flow, T)> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut flow = Self::load(&tx, id)?;
        let before = flow.view.clone();
        let sequence = flow.runtime_sequence;
        let catching_up = flow.catching_up;
        flow.previous = Some(before.clone());
        let output = update(&mut flow)?;
        if !flow.events.is_empty()
            || !flow.batches.is_empty()
            || before.meta != *flow.meta()
            || before.nodes != flow.view.nodes
            || sequence != flow.runtime_sequence
            || catching_up != flow.catching_up
        {
            Self::save(&tx, &mut flow, &before)?;
        }
        tx.commit()?;
        Ok((flow, output))
    }

    pub fn history(&self, offset: usize) -> Result<Vec<Value>> {
        let mut stmt = self
            .0
            .prepare("SELECT summary FROM flows ORDER BY updated DESC,id LIMIT 100 OFFSET ?1")?;
        let mut result = Vec::new();
        for item in stmt.query_map([offset], |row| row.get::<_, String>(0))? {
            result.push(serde_json::from_str(&item?)?);
        }
        Ok(result)
    }

    pub fn frames(&self, id: &str, after: i64, through: Option<i64>) -> Result<Value> {
        let end: i64 = self.0.query_row(
            "SELECT coalesce(max(cursor),0) FROM frames WHERE flow=?1",
            [id],
            |r| r.get(0),
        )?;
        ensure!(end > 0, "Unknown workflow");
        let end = through.map_or(end, |n| n.min(end));
        ensure!(
            after >= 0 && after <= end,
            "Invalid cursor. Request a new snapshot."
        );
        let mut stmt=self.0.prepare("SELECT data FROM frames WHERE flow=?1 AND cursor>?2 AND cursor<=?3 ORDER BY cursor LIMIT 64")?;
        let mut frames = Vec::new();
        let mut bytes = 0;
        for raw in stmt.query_map(params![id, after, end], |r| r.get::<_, String>(0))? {
            let raw = raw?;
            if !frames.is_empty() && bytes + raw.len() > 320_000 {
                break;
            }
            bytes += raw.len();
            frames.push(serde_json::from_str::<Value>(&raw)?);
        }
        Ok(json!({"workflowId":id,"frames":frames,"end":end}))
    }
}
