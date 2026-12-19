//! Read the existing review, run, runtime and publication ledgers. Only the
//! display projection and its cursor belong to the panel.
use super::{
    model::{now, timestamp, Flow, Node},
    native,
    redact::{clean, fields, text},
};
use crate::{
    dispatch::{
        codex_runtime::{CodexRuntimeStore, PendingRequest},
        packaging, ApprovalRequest, ApprovalStatus, DispatchRun, DispatchStore, TaskPackage,
    },
    handoff::Handoff,
    paths::IssueFinderPaths,
};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};

fn alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        // Signal zero checks liveness without signalling the process.
        let result = unsafe { libc::kill(pid as i32, 0) };
        result == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        true
    }
}

fn approval(f: &mut Flow, a: &ApprovalRequest, label: &str, mut context: Value) {
    let status = match a.status {
        ApprovalStatus::Pending => "needs_input",
        ApprovalStatus::Approved => "completed",
        _ => "rejected",
    };
    context["prompt"] = json!(a.prompt);
    context["type"] = json!(a.approval_type.as_str());
    context["decision"] = json!(a.status.as_str());
    let mut node = Node::new(
        &a.id,
        "approval",
        label,
        status,
        timestamp(&a.created_at),
        context,
    );
    node.end = a.resolved_at.as_deref().map(timestamp);
    f.upsert(node);
}

pub(super) fn review(store: &DispatchStore, f: &mut Flow) -> Result<()> {
    let detail = packaging::show_issue_review(store, &f.review_id)?;
    let a = detail.approval_request;
    let issue = detail.issue_task;
    ensure!(
        f.task_id.is_empty() || f.task_id == issue.id,
        "Review is for another task"
    );
    f.task_id = issue.id;
    f.meta_mut().issue = text(&issue.issue_key);
    f.meta_mut().title = text(&issue.title);
    let mut data = fields(
        &a.details_json,
        &["issueKey", "priority", "category", "inboxId"],
    );
    if let Some(source) = detail.handoff_artifact {
        let handoff: Handoff = serde_json::from_slice(&store.read_artifact_bytes(&source.id)?)?;
        f.meta_mut().workspace = text(&handoff.workspace.path);
        data["workspace"] = json!(handoff.workspace);
        data["instructions"] = json!(handoff.instructions);
    }
    approval(f, &a, "审核 Issue 与工作区", data);
    f.meta_mut().phase = match a.status {
        ApprovalStatus::Pending => "review",
        ApprovalStatus::Approved => {
            if let Some(package) = detail
                .package
                .filter(|p| p.provenance.review_approval_id == a.id)
            {
                f.package_id = detail.package_artifact.context("Missing TaskPackage")?.id;
                show_package(
                    f,
                    &package,
                    a.resolved_at.as_deref().map(timestamp).unwrap_or_else(now),
                )?;
                "reviewed"
            } else {
                "superseded"
            }
        }
        _ => "rejected",
    }
    .into();
    Ok(())
}

fn show_package(f: &mut Flow, package: &TaskPackage, at: i64) -> Result<()> {
    let id = format!("package-{}", f.package_id);
    f.meta_mut().workspace = text(&package.workspace.path);
    if f.node(&id).is_none() {
        let data = fields(
            &serde_json::to_value(package)?,
            &[
                "goal",
                "constraints",
                "workspace",
                "runtimePolicy",
                "successCriteria",
                "interactionPolicy",
                "contextSnapshot",
            ],
        );
        f.upsert(Node::new(
            &id,
            "package",
            "已生成任务包",
            "completed",
            at,
            data,
        ));
    }
    Ok(())
}

pub(super) fn requests(paths: &IssueFinderPaths, run: &DispatchRun) -> Result<Vec<PendingRequest>> {
    let (Some(thread), Some(turn)) = (&run.selected_thread_id, &run.current_turn_id) else {
        return Ok(vec![]);
    };
    let pending = CodexRuntimeStore::open(paths)?.pending_server_requests()?;
    Ok(pending
        .into_iter()
        .filter(|r| {
            r.thread_id.as_ref() == Some(thread)
                && r.turn_id.as_ref() == Some(turn)
                && (r.connection_epoch != "candidate_result" || r.payload["runId"] == run.id)
        })
        .collect())
}

pub(super) fn request_view(r: &PendingRequest) -> Value {
    let p = &r.payload;
    let mut data = fields(
        p,
        &[
            "command",
            "cwd",
            "reason",
            "grantRoot",
            "message",
            "summary",
            "failureReason",
            "questions",
            "permissions",
            "additionalPermissions",
            "availableDecisions",
            "networkApprovalContext",
            "itemId",
        ],
    );
    let kind = match r.method.as_str() {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => "approval",
        "item/permissions/requestApproval" => "permissions",
        "item/tool/requestUserInput" => "questions",
        "issue-finder.submit_result/needs_user" => "answer",
        "mcpServer/elicitation/request"
            if p["mode"] == "form"
                && p["serverName"] == "issue_finder"
                && p["_meta"]["codex_approval_kind"] == "mcp_tool_call"
                && matches!(
                    p["_meta"]["tool_name"].as_str(),
                    Some("read_context" | "submit_result")
                )
                && p["requestedSchema"]["properties"]
                    .as_object()
                    .is_some_and(|properties| properties.is_empty()) =>
        {
            data["server"] = p["serverName"].clone();
            data["tool"] = p["_meta"]["tool_name"].clone();
            data["arguments"] = fields(
                &p["_meta"]["tool_params"],
                &[
                    "handoffId",
                    "section",
                    "maxBytes",
                    "runId",
                    "issueTaskId",
                    "packageId",
                    "status",
                    "summary",
                    "changedFiles",
                    "successCriteria",
                    "validation",
                    "residualRisks",
                    "failureReason",
                    "suggestedGitHubReply",
                ],
            );
            "workerTool"
        }
        "mcpServer/elicitation/request" => "elicitation",
        _ => "unsupported",
    };
    if kind == "elicitation" {
        data["requestedSchema"] = p["requestedSchema"].clone();
    }
    let filtered = clean(data.clone());
    json!({"id":r.id,"kind":kind,"method":r.method,"data":filtered,"redacted":data!=filtered})
}

fn request_parent(f: &Flow, entry: &Value) -> Option<String> {
    let turn = &f.meta().turn_id;
    if let Some(item) = entry["data"]["itemId"].as_str() {
        if let Some(n) = f.node(&format!("item-{turn}-{item}")) {
            return Some(n.id.clone());
        }
    }
    // Some App Server versions omit itemId for MCP elicitation. Associate
    // only an unambiguous active call within this turn, never a nearby row.
    if entry["kind"] == "workerTool" {
        let mut matching = f.view.nodes.iter().filter(|n| {
            n.kind == "tool"
                && n.status == "running"
                && n.data["turnId"] == *turn
                && n.data["server"] == entry["data"]["server"]
                && n.data["tool"] == entry["data"]["tool"]
                && n.data["section"] == entry["data"]["arguments"]["section"]
        });
        if let (Some(n), None) = (matching.next(), matching.next()) {
            return Some(n.id.clone());
        }
    }
    f.node(&format!("turn-{turn}")).map(|n| n.id.clone())
}

fn pending(paths: &IssueFinderPaths, f: &mut Flow, run: &DispatchRun) -> Result<()> {
    let current = if matches!(run.status.as_str(), "running" | "needs_user" | "evaluating") {
        requests(paths, run)?
            .iter()
            .map(request_view)
            .collect::<Vec<_>>()
    } else {
        vec![]
    };
    let unsettled: Vec<_> = f
        .view
        .nodes
        .iter()
        .filter(|n| {
            n.status == "queued"
                || (n.kind == "request"
                    && n.status == "needs_input"
                    && !current.iter().any(|entry| entry["id"] == n.id))
        })
        .cloned()
        .collect();
    if !unsettled.is_empty() {
        let runtime = CodexRuntimeStore::open(paths)?;
        for mut node in unsettled {
            let output = &node.data["output"];
            let state = if node.kind == "request" {
                runtime.request_status(&node.id)?
            } else if let Some(id) = output["requestId"].as_str() {
                runtime.request_status(id)?
            } else if let Some(id) = output["outboxId"].as_str() {
                runtime.outbox_entry(id)?.map(|e| e.status)
            } else {
                None
            };
            node.status = match state.as_deref() {
                Some("sent" | "resolved") => "resolved",
                Some("response_ready") if f.live() => "queued",
                Some("pending") if f.live() && node.kind != "request" => "queued",
                _ => "expired",
            }
            .into();
            if node.status == "queued" {
                node.end = None;
            } else {
                node.end = Some(now());
            }
            f.upsert(node);
        }
    }
    for entry in &current {
        let id = entry["id"].as_str().context("Missing request id")?;
        if f.node(id).is_some_and(|n| n.data == *entry) {
            continue;
        }
        let label = match entry["kind"].as_str() {
            Some("approval" | "permissions" | "workerTool") => "Worker 请求授权",
            Some("answer" | "questions" | "elicitation") => "Worker 等待回答",
            _ => "需要在 Codex 中处理",
        };
        let mut node = Node::new(id, "request", label, "needs_input", now(), entry.clone());
        node.parent_id = request_parent(f, entry);
        f.upsert(node);
    }
    f.meta_mut().pending = current;
    Ok(())
}

fn artifacts(store: &DispatchStore, run: &DispatchRun, f: &mut Flow) -> Result<()> {
    for artifact in store.list_artifacts_for_run(&run.id)? {
        let id = &artifact.id;
        if !matches!(
            artifact.kind.as_str(),
            "candidate_result" | "evaluation_report"
        ) || f.node(id).is_some()
        {
            continue;
        }
        let at = timestamp(&artifact.created_at);
        let data = store
            .read_artifact_bytes(id)
            .and_then(|bytes| Ok(serde_json::from_slice::<Value>(&bytes)?));
        let mut n = match data {
            Ok(result) if artifact.kind == "candidate_result" => {
                let candidate = fields(
                    &result,
                    &[
                        "summary",
                        "status",
                        "changedFiles",
                        "successCriteria",
                        "reproduction",
                        "validation",
                        "residualRisks",
                        "failureReason",
                        "suggestedGitHubReply",
                    ],
                );
                Node::new(
                    id,
                    "verify",
                    "Worker 提交的验证证据",
                    "completed",
                    at,
                    candidate,
                )
            }
            Ok(report) => {
                let status = match report["disposition"].as_str() {
                    Some("accepted_success") => "completed",
                    Some("accepted_partial") => "partial",
                    Some("retry") => "retrying",
                    Some("needs_user") => "needs_input",
                    _ => "failed",
                };
                Node::new(
                    id,
                    "evaluate",
                    "检查验收条件",
                    status,
                    at,
                    fields(
                        &report,
                        &[
                            "disposition",
                            "attempt",
                            "checks",
                            "feedback",
                            "candidateResultArtifactId",
                        ],
                    ),
                )
            }
            Err(error) => Node::new(
                id,
                "error",
                "无法验证产物完整性",
                "failed",
                at,
                json!({"error":error.to_string()}),
            ),
        };
        n.data["artifactId"] = json!(id);
        f.upsert(n);
        f.emit(json!({"type":"CUSTOM","name":artifact.kind,"value":{"nodeId":id}}));
        f.checkpoint(at);
    }
    for failure in store.list_dispatch_failures_for_run(&run.id)? {
        if f.node(&failure.id).is_none() {
            f.upsert(Node::new(&failure.id,"error",&failure.message,"failed",timestamp(&failure.created_at),
                json!({"phase":failure.phase,"code":failure.code,"retryable":failure.retryable,"class":failure.failure_class})));
        }
    }
    Ok(())
}

fn publication(store: &DispatchStore, run: &DispatchRun, f: &mut Flow) -> Result<()> {
    let decisions = store.list_github_interaction_decisions_for_run(&run.id)?;
    let Some(d) = decisions.iter().max_by_key(|d| &d.created_at) else {
        return Ok(());
    };
    let mut data = json!({"reason":d.reason_code,"reasons":d.reasons_json,"decision":d.decision_kind,"status":"no_comment"});
    if let Some(id) = &d.github_interaction_id {
        let interaction = store.get_github_interaction(id)?;
        ensure!(
            interaction.issue_task_id == run.issue_task_id
                && interaction.body_artifact_id == d.body_artifact_id,
            "GitHub draft no longer matches this task"
        );
        f.interaction_id = id.to_string();
        let body_id = interaction
            .body_artifact_id
            .context("Missing comment body")?;
        let body = String::from_utf8(store.read_artifact_bytes(&body_id)?)?;
        data["status"] = json!(interaction.status.as_str());
        data["body"] = json!(text(&body));
        data["redacted"] = json!(data["body"] != body);
        data["commentId"] = json!(interaction.github_comment_id);
        data["error"] = json!(interaction.error);
    }
    let status = match data["status"].as_str() {
        Some("draft" | "approved") => "needs_input",
        Some("rejected") => "rejected",
        Some("failed") => "failed",
        _ => "completed",
    };
    f.meta_mut().github = clean(data.clone());
    f.upsert(Node::new(
        &d.id,
        "github",
        "GitHub 评论",
        status,
        timestamp(&d.created_at),
        data,
    ));
    Ok(())
}

fn dispatch(paths: &IssueFinderPaths, store: &DispatchStore, f: &mut Flow) -> Result<()> {
    let run = store.get_dispatch_run(&f.meta().run_id)?;
    let issue = store.get_issue_task(&run.issue_task_id)?;
    ensure!(
        f.task_id.is_empty() || f.task_id == issue.id,
        "Run does not belong to this issue"
    );
    f.task_id = issue.id;
    f.meta_mut().title = text(&issue.title);
    f.meta_mut().issue = text(&issue.issue_key);
    if f.last_status.is_empty() {
        if f.cursor == 0 {
            f.meta_mut().created = timestamp(&run.created_at);
        }
        if let Some(id) = &run.package_artifact_id {
            ensure!(
                f.package_id.is_empty() || f.package_id == *id,
                "Task package changed since review"
            );
            f.package_id = id.to_owned();
            let artifact = store.get_artifact(id)?;
            let package: TaskPackage = serde_json::from_slice(&store.read_artifact_bytes(id)?)?;
            show_package(f, &package, timestamp(&artifact.created_at))?;
        }
    }
    let valid = run.package_artifact_id.is_some()
        && run.package_artifact_id == issue.current_package_artifact_id;
    for a in store.list_approval_requests_for_run(&run.id)? {
        if a.approval_type.as_str() == "dispatch" {
            let mut context = fields(
                &a.details_json,
                &["issueKey", "agentId", "executionMode", "selectedThreadId"],
            );
            context["runId"] = json!(run.id);
            context["packageId"] = json!(run.package_artifact_id);
            approval(f, &a, "批准受管执行", context);
        }
    }
    for event in store.list_dispatch_events_for_run(&run.id)? {
        let label = match event.event_kind.as_str() {
            "dispatch_starting" => "Supervisor 启动",
            "thread_started" => "已启动 Codex 线程",
            "thread_resumed" => "已恢复 Codex 线程",
            "a2a_result_imported" => "已导入外部结果",
            _ => continue,
        };
        if f.node(&event.id).is_none() {
            f.upsert(Node::new(
                &event.id,
                "runtime",
                label,
                "completed",
                timestamp(&event.created_at),
                json!({"source":event.source,"threadId":event.thread_id}),
            ));
        }
    }
    let phase = match run.status.as_str() {
        _ if run.approval_state == ApprovalStatus::Rejected => "rejected",
        "approved" | "proposed" if !valid => "superseded",
        "approved" if run.supervisor_pid.is_some() && run.failure_reason.is_none() => "starting",
        "succeeded" | "partial" | "canceled" | "failed" => "unconfirmed",
        other => other,
    };
    if f.meta().outcome.is_null() {
        f.meta_mut().phase = phase.into();
    }
    f.meta_mut().thread_id = run.selected_thread_id.clone().unwrap_or_default();
    f.meta_mut().turn_id = run.current_turn_id.clone().unwrap_or_default();
    f.meta_mut().attempt = run.attempt_count;
    if f.live() && f.interrupt.is_none() || f.last_status.is_empty() {
        f.start();
    }
    if f.last_status.is_empty() {
        f.checkpoint(timestamp(&run.created_at));
    }
    native::sync(paths, &run, f)?;
    pending(paths, f, &run)?;
    if !f.meta().pending.is_empty() && phase == "running" {
        f.meta_mut().phase = "needs_user".into();
    }
    if f.catching_up {
        return Ok(());
    }
    artifacts(store, &run, f)?;
    // The old evaluation remains in the replay. Once another attempt starts,
    // it no longer represents a request for the person viewing this run.
    for node in &mut f.view.nodes {
        if node.kind == "evaluate"
            && matches!(node.status.as_str(), "needs_input" | "retrying")
            && node.data["attempt"]
                .as_u64()
                .is_some_and(|n| n < u64::from(run.attempt_count))
        {
            node.status = "resolved".into();
        }
    }
    if let Some(outcome) = store.find_dispatch_run_outcome_by_run(&run.id)? {
        let phase = match outcome.outcome_kind.as_str() {
            "success" => "succeeded",
            "canceled" => "cancelled",
            status => status,
        };
        let data = clean(
            json!({"status":phase,"attempt":outcome.final_attempt,"validation":outcome.validation_outcome,
            "failureClass":outcome.failure_class,"detail":outcome.failure_detail,"resultId":outcome.result_artifact_id,
            "evaluationId":outcome.evaluation_artifact_id}),
        );
        f.meta_mut().phase = phase.into();
        f.meta_mut().outcome = data.clone();
        let open = f.view.nodes.iter().any(|node| node.status == "running");
        f.meta_mut().finalizing = open
            && run.supervisor_pid.is_some_and(alive)
            && now() - timestamp(&outcome.recorded_at) < 12_000;
        if open && !f.meta().finalizing {
            native::end_incomplete(f);
        }
        let status = if phase == "succeeded" {
            "completed"
        } else {
            phase
        };
        f.upsert(Node::new(
            &outcome.id,
            "outcome",
            "最终结果",
            status,
            timestamp(&outcome.recorded_at),
            data,
        ));
    } else if phase == "unconfirmed" {
        f.upsert(Node::new(
            "unconfirmed",
            "error",
            "运行已停止，尚无最终验收记录",
            "partial",
            timestamp(run.completed_at.as_deref().unwrap_or(&run.created_at)),
            json!({"status":run.status,"error":run.failure_reason}),
        ));
    }
    if f.live() && run.supervisor_pid.is_some_and(|pid| !alive(pid)) {
        f.meta_mut().phase = "disconnected".into();
        f.meta_mut().pending.clear();
        if f.node("disconnected").is_none() {
            f.upsert(Node::new(
                "disconnected",
                "connection",
                "Supervisor 已退出，需核对工作区",
                "failed",
                now(),
                json!({"runId":run.id}),
            ));
        }
    }
    publication(store, &run, f)?;
    f.last_status = run.status.as_str().to_owned();
    Ok(())
}

pub(super) fn settle(f: &mut Flow) {
    if f.meta().busy || f.catching_up || f.meta().finalizing {
        return;
    }
    let interrupt = f
        .meta()
        .pending
        .first()
        .and_then(|p| p["id"].as_str())
        .map(str::to_string)
        .or_else(|| {
            f.view
                .nodes
                .iter()
                .rev()
                .find(|n| {
                    matches!(n.kind.as_str(), "approval" | "github") && n.status == "needs_input"
                })
                .map(|n| n.id.clone())
        });
    if let Some(id) = interrupt {
        if f.interrupt.as_deref() != Some(&id) {
            f.start();
            f.close(Some((&id, "user_input")));
        }
    } else {
        if f.interrupt.is_some() {
            f.start();
        }
        if !f.live() {
            f.close(None);
        }
    }
}

pub(super) fn refresh(paths: &IssueFinderPaths, f: &mut Flow) -> Result<()> {
    if f.meta().busy {
        if f.owner.is_some_and(alive) {
            return Ok(());
        }
        f.fail("面板服务在操作期间退出。请核对记录，操作不会自动重试。");
    }
    let before = f.meta().clone();
    if !before.run_id.is_empty() || !f.review_id.is_empty() {
        let store = DispatchStore::open(paths.clone())?;
        if f.previous.is_none() {
            f.previous = Some(f.view.clone());
        }
        if !before.run_id.is_empty() {
            dispatch(paths, &store, f)?;
        } else {
            review(&store, f)?;
        }
        let after = f.meta();
        if after.phase != before.phase
            || after.turn_id != before.turn_id
            || after.pending != before.pending
            || after.github != before.github
        {
            f.meta_mut().version += 1;
        }
    }
    settle(f);
    Ok(())
}
