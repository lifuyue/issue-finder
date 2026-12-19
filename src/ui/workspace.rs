//! Current-conversation work uses the same prepared checkout as control.
//! Only inspect a known ready handoff, never a caller-supplied Git directory.
use super::action::required;
use crate::{
    handoff::HandoffWorkspace,
    inbox::{self, InboxItem, InboxStatus},
    paths::IssueFinderPaths,
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{fs, path::Path, process::Command};

fn select(paths: &IssueFinderPaths, selector: &Value) -> Result<InboxItem> {
    if let Some(id) = selector["inboxId"].as_str() {
        return inbox::find_item(paths, id);
    }
    let path = Path::new(required(selector, "workspace")?);
    ensure!(path.is_absolute(), "Use an absolute workspace path");
    let mut items = inbox::load_index(paths)?.items.into_iter().filter(|item| {
        item.status == InboxStatus::Ready && paths.workspace_path_for(&item.repo_full_name) == path
    });
    let item = items.next().context("未找到这个工作区的准备记录")?;
    ensure!(
        items.next().is_none(),
        "多个任务使用此工作区，请从历史记录打开对应任务"
    );
    Ok(item)
}

pub(super) fn inspect(paths: &IssueFinderPaths, selector: &Value) -> Result<Value> {
    let item = select(paths, selector)?;
    crate::workspace::validate_repository_name(&item.repo_full_name)?;
    ensure!(
        item.status == InboxStatus::Ready
            && Path::new(&item.id)
                .file_name()
                .is_some_and(|name| name == item.id.as_str()),
        "Invalid or inactive handoff"
    );
    let dir = paths.inbox_item_dir(&item.id);
    let file = dir.join("workspace.json");
    let root = paths.workspace_path_for(&item.repo_full_name);
    ensure!(
        !dir.is_symlink()
            && !file.is_symlink()
            && file.is_file()
            && file.metadata()?.len() <= 65536
            && !root.is_symlink()
            && root.join(".git").is_dir()
            && !root.join(".git").is_symlink(),
        "Missing or invalid prepared workspace"
    );
    let workspace: HandoffWorkspace = serde_json::from_slice(&fs::read(file)?)?;
    ensure!(
        Path::new(&workspace.path) == root,
        "Unexpected workspace path"
    );
    let status = Command::new("git")
        .current_dir(&root)
        .args([
            "--no-optional-locks",
            "-c",
            "core.fsmonitor=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--branch",
            "--no-renames",
            "--untracked-files=all",
        ])
        .output()?;
    ensure!(status.status.success(), "Unable to read workspace status");
    let mut entries = status.stdout.split(|b| *b == 0);
    let heading = String::from_utf8_lossy(entries.next().unwrap_or_default());
    let branch = heading
        .strip_prefix("## ")
        .unwrap_or_default()
        .split("...")
        .next()
        .unwrap_or_default();
    ensure!(
        branch == workspace.branch,
        "工作区分支已更改，请核对任务后重试"
    );
    let mut changed = vec![];
    let mut staged = vec![];
    let mut untracked = vec![];
    for entry in entries.filter(|entry| entry.len() > 3) {
        let path = String::from_utf8_lossy(&entry[3..]);
        if entry.starts_with(b"??") {
            untracked.push(path);
            continue;
        }
        if entry[0] != b' ' {
            staged.push(path.clone());
        }
        if entry[1] != b' ' {
            changed.push(path);
        }
    }
    Ok(
        json!({"status":"in_progress","taskId":item.id,"title":item.title,
        "issue":format!("{}#{}",item.repo_full_name,item.issue_number),
        "workspace":{"path":workspace.path,"branch":branch},
        "changes":{"changedFiles":changed,"stagedFiles":staged,"untrackedFiles":untracked}}),
    )
}
