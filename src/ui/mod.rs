//! Issue Finder MCP App. The host owns the webview and the stdio transport.
//! There is no HTTP listener and panel lifetime never owns a Worker.
mod action;
mod model;
mod native;
mod projection;
mod redact;
mod store;
#[cfg(test)]
mod tests;
mod transport;

use crate::{config::Config, dispatch::DispatchStore, paths::IssueFinderPaths};
use anyhow::{bail, ensure, Context, Result};
use model::{timestamp, Flow};
use redact::{clean, fields, text};
use serde_json::{json, Value};
use store::Journal;
pub use transport::serve;

struct Panel {
    paths: IssueFinderPaths,
    config: Config,
    key: String,
    decisions: bool,
}

fn snapshot(f: &Flow) -> Value {
    json!({"workflowId":f.meta().id,"cursor":f.cursor,"catchingUp":f.catching_up,"snapshot":f.view})
}

fn summary(f: &Flow) -> Value {
    let m = f.meta();
    json!({"workflowId":m.id,"title":m.title,"issue":m.issue,"runId":m.run_id,"mode":m.mode,
        "phase":m.phase,"busy":m.busy,"awaitingInput":!m.pending.is_empty(),
        "outcome":m.outcome,"latest":f.view.nodes.last().map(|n|json!({"id":n.id,"kind":n.kind,"status":n.status}))})
}

impl Panel {
    fn history(&self, db: &Journal, offset: usize) -> Result<Value> {
        let flows = db.history(offset)?;
        let mut runs = vec![];
        let mut inbox = vec![];
        let mut sessions = vec![];
        let mut warnings = vec![];
        if offset == 0 {
            if self.paths.dispatch_db_path().exists() {
                let load = || -> Result<Vec<Value>> {
                    let store = DispatchStore::open(self.paths.clone())?;
                    let mut records = vec![];
                    for issue in store.list_issue_tasks()? {
                        for run in store.list_dispatch_runs_for_issue_task(&issue.id)? {
                            if flows.iter().any(|flow| flow["runId"] == run.id) {
                                continue;
                            }
                            records.push(json!({"runId":run.id,"title":text(&issue.title),"issue":text(&issue.issue_key),
                                "phase":run.status.as_str(),"updated":timestamp(&run.created_at),"mode":"dispatch"}));
                        }
                    }
                    records.sort_by_key(|r| std::cmp::Reverse(r["updated"].as_i64()));
                    records.truncate(100);
                    Ok(records)
                };
                match load() {
                    Ok(list) => runs = list,
                    Err(e) => warnings.push(text(&e.to_string())),
                }
            }
            match crate::inbox::load_index(&self.paths) {
                Ok(index) => {
                    for i in index
                        .items
                        .into_iter()
                        .filter(|i| i.status == crate::inbox::InboxStatus::Ready)
                        .take(50)
                    {
                        inbox.push(json!({"inboxId":i.id,"title":text(&i.title),"issue":format!("{}#{}",text(&i.repo_full_name),i.issue_number),
                        "phase":"ready","updated":timestamp(&i.created_at),"mode":"dispatch"}));
                    }
                }
                Err(e) => warnings.push(text(&e.to_string())),
            }
            let dir = self.paths.sessions_dir();
            if dir.is_dir() && !dir.is_symlink() {
                for entry in std::fs::read_dir(dir)?.flatten().take(100) {
                    let file = entry.path().join("task.json");
                    if entry.path().is_symlink()
                        || file.is_symlink()
                        || !file.is_file()
                        || file.metadata()?.len() > 8_388_608
                    {
                        continue;
                    }
                    if let Ok(t) = serde_json::from_reader::<_, crate::session::SessionTask>(
                        std::fs::File::open(file)?,
                    ) {
                        sessions.push(json!({"workspace":text(&t.workspace.path),"title":text(&t.issue.title),
                            "issue":format!("{}#{}",text(&t.issue.repo_full_name),t.issue.number),"mode":"session","phase":"session"}));
                    }
                }
            }
        }
        Ok(
            json!({"history":flows,"runs":runs,"inbox":inbox,"sessions":sessions,"warnings":warnings,
            "nextOffset":if flows.len()==100 {Some(offset+100)} else {None}}),
        )
    }

    fn select(&self, db: &mut Journal, a: &Value) -> Result<Flow> {
        if let Some(run) = a["runId"].as_str().filter(|s| !s.is_empty()) {
            return db.attach(run, |f| projection::refresh(&self.paths, f));
        }
        let id = action::required(a, "workflowId")?;
        Ok(db.update(id, |f| projection::refresh(&self.paths, f))?.0)
    }

    fn call(&self, name: &str, mut a: Value) -> Result<(Value, Value)> {
        let mut db = Journal::open(&self.paths)?;
        ensure!(a.is_object(), "Expected an arguments object");
        let mut public = json!({"panel":"issue-finder"});
        let mut panel = match name {
            "issue_panel_open" => {
                if a["workflowId"].is_string() || a["runId"].is_string() {
                    let flow = self.select(&mut db, &a)?;
                    public = summary(&flow);
                    snapshot(&flow)
                } else {
                    self.history(&db, 0)?
                }
            }
            "issue_panel_read" => {
                if a["workflowId"].is_string() || a["runId"].is_string() {
                    let flow = self.select(&mut db, &a)?;
                    public = summary(&flow);
                    if let Some(id) = a["nodeId"].as_str() {
                        let node = flow.node(id).context("Unknown node")?;
                        public["node"] = json!({"id":node.id,"kind":node.kind,"label":node.label,"status":node.status,
                            "detail":fields(&node.data,&["summary","error","exitCode","validation","checks","feedback","changedFiles","disposition","detail"])});
                    }
                } else {
                    public =
                        json!({"recent":db.history(0)?.into_iter().take(12).collect::<Vec<_>>()});
                }
                return Ok((public, Value::Null));
            }
            "issue_panel_sync" => {
                if a["history"] == true {
                    self.history(&db, a["offset"].as_u64().unwrap_or(0).min(100_000) as usize)?
                } else if let Some(after) = a["after"].as_i64() {
                    let id = action::required(&a, "workflowId")?;
                    if a["replay"] == true {
                        db.frames(id, after, a["through"].as_i64())?
                    } else {
                        let f = self.select(&mut db, &a)?;
                        ensure!(id == f.meta().id, "Workflow changed");
                        let mut page = db.frames(id, after, Some(f.cursor))?;
                        page["catchingUp"] = json!(f.catching_up);
                        page
                    }
                } else {
                    let f = self.select(&mut db, &a)?;
                    snapshot(&f)
                }
            }
            "issue_panel_action" => {
                let token = a.as_object_mut().unwrap().remove("panelKey");
                ensure!(
                    token.as_ref().and_then(Value::as_str) == Some(&self.key),
                    "Reopen the panel before acting"
                );
                if a["workflowId"].is_string() {
                    ensure!(
                        a.get("runId").is_none(),
                        "Actions are scoped to the current workflow"
                    );
                    self.select(&mut db, &a)?;
                }
                let (flow, job) = db.claim(&a, |f| action::reserve(&self.paths, f, &a))?;
                if let Some(job) = job {
                    let (paths, config, id) = (
                        self.paths.clone(),
                        self.config.clone(),
                        flow.meta().id.clone(),
                    );
                    tokio::task::spawn_blocking(move || action::execute(paths, config, id, job));
                }
                snapshot(&flow)
            }
            _ => bail!("Unknown panel tool"),
        };
        if matches!(name, "issue_panel_open" | "issue_panel_sync") {
            panel["panelKey"] = json!(self.key);
            panel["capabilities"] = json!({"decisions":self.decisions});
        }
        if name == "issue_panel_open" {
            panel["initial"] = clean(fields(
                &a,
                &[
                    "query",
                    "repo",
                    "issue",
                    "workspace",
                    "nodeId",
                    "view",
                    "profile",
                    "intent",
                ],
            ));
        }
        Ok((public, panel))
    }
}
