//! Translate a small set of human actions to existing semantic tools. Never
//! forward caller-supplied tool names, run IDs, approval IDs or shell commands.
use super::{
    model::{timestamp, Flow, Node},
    projection,
    redact::{fields, text},
    store::Journal,
};
use crate::{
    config::{Config, DecisionProvider},
    dispatch::{codex_runtime::CodexRuntimeStore, DispatchRuntime, DispatchStore},
    github::IssueRef,
    paths::IssueFinderPaths,
    recommendation::RecommendationEventType,
    tool_runtime::{IssueFinderToolInvocation, IssueFinderToolRuntime},
};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};

pub(super) struct Job {
    name: &'static str,
    session: bool,
    arguments: Value,
    profile: Value,
    decision_provider: Option<DecisionProvider>,
}

pub(super) fn required<'a>(args: &'a Value, key: &str) -> Result<&'a str> {
    let value = args[key]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .with_context(|| format!("Missing {key}"))?;
    ensure!(
        value.len() <= 4096 && !value.contains('\0'),
        "Invalid {key}"
    );
    Ok(value)
}

fn issue(args: &Value) -> Result<String> {
    let parsed = IssueRef::parse(required(args, "issue")?)?;
    crate::workspace::validate_repository_name(&parsed.repo_full_name())?;
    ensure!(parsed.number > 0, "Invalid issue number");
    Ok(format!("{}#{}", parsed.repo_full_name(), parsed.number))
}

fn response(request: &Value, args: &Value) -> Result<Value> {
    let accept = args["decision"] == "accept";
    let decline = args["decision"] == "decline";
    let data = &request["data"];
    ensure!(
        !accept || request["redacted"] == false,
        "Cannot approve an incomplete request"
    );
    match request["kind"].as_str() {
        Some("approval") => {
            ensure!(accept || decline, "Choose allow once or decline");
            ensure!(
                !accept
                    || data["command"].is_string()
                    || request["method"] == "item/fileChange/requestApproval"
                    || data["networkApprovalContext"].is_object(),
                "Incomplete command details"
            );
            if let Some(choices) = data["availableDecisions"].as_array() {
                ensure!(choices.contains(&args["decision"]), "Decision unavailable");
            }
            Ok(json!({"decision":args["decision"]}))
        }
        Some("permissions") => {
            ensure!(
                decline || (accept && data["permissions"].is_object()),
                "Incomplete permissions request"
            );
            Ok(
                json!({"permissions":if accept {data["permissions"].clone()} else {json!({})},"scope":"turn"}),
            )
        }
        Some("answer") => Ok(json!({"answer":required(args,"answer")?})),
        Some("workerTool") if accept => Ok(json!({"action":"accept","content":{},"_meta":null})),
        Some("questions") => {
            let mut answers = json!({});
            let questions = data["questions"].as_array().context("Missing questions")?;
            ensure!(!questions.is_empty(), "Empty questions");
            for q in questions {
                let id = required(q, "id")?;
                ensure!(
                    q["isSecret"] != true,
                    "Secret input requires the native client"
                );
                let answer = required(&args["answers"], id)?;
                if let Some(options) = q["options"].as_array() {
                    ensure!(
                        options.is_empty()
                            || q["isOther"] == true
                            || options.iter().any(|o| o["label"] == answer),
                        "Choose a listed option"
                    );
                }
                answers[id] = json!({"answers":[answer]});
            }
            Ok(json!({"answers":answers}))
        }
        Some("elicitation" | "workerTool") if decline => {
            Ok(json!({"action":"decline","content":null,"_meta":null}))
        }
        _ => bail!("This request needs the native client"),
    }
}

fn worker(
    paths: &IssueFinderPaths,
    f: &Flow,
    op: &str,
    args: &Value,
) -> Result<(&'static str, &'static str, Value)> {
    let m = f.meta();
    ensure!(
        matches!(m.phase.as_str(), "running" | "needs_user")
            && !m.turn_id.is_empty()
            && !f.catching_up,
        "No active Worker turn"
    );
    let run = DispatchStore::open(paths.clone())?.get_dispatch_run(&m.run_id)?;
    ensure!(
        run.selected_thread_id.as_ref() == Some(&m.thread_id)
            && run.current_turn_id.as_ref() == Some(&m.turn_id)
            && matches!(run.status.as_str(), "running" | "needs_user"),
        "Worker turn changed. Refresh first."
    );
    if op == "respond" {
        let key = required(args, "pendingId")?;
        let pending = projection::requests(paths, &run)?
            .into_iter()
            .find(|r| r.id == key)
            .context("Request is no longer pending")?;
        let view = projection::request_view(&pending);
        ensure!(m.pending.contains(&view), "Request changed. Refresh first.");
        return Ok((
            "dispatch_respond",
            "提交答复",
            json!({"requestId":key,"response":response(&view,args)?}),
        ));
    }
    let turn = CodexRuntimeStore::open(paths)?
        .latest_turn(&m.thread_id)?
        .context("No active turn")?;
    ensure!(
        turn.id == m.turn_id && !turn.terminal(),
        "Turn already ended"
    );
    if op == "interrupt" {
        ensure!(args["confirm"] == true, "Confirm interruption first");
        Ok((
            "dispatch_interrupt",
            "请求中断当前轮次",
            json!({"runId":m.run_id,"turnId":m.turn_id}),
        ))
    } else {
        Ok((
            "dispatch_steer",
            "补充指令",
            json!({"runId":m.run_id,"turnId":m.turn_id,"message":required(args,"message")?}),
        ))
    }
}

fn search(a: &Value) -> Result<Value> {
    let mut query =
        json!({"limit":a["limit"].as_u64().unwrap_or(8).clamp(1,20),"recordExposure":false});
    if let Some(repo) = a["repo"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
        crate::workspace::validate_repository_name(repo)?;
        query["repo"] = json!(repo);
    }
    if let Some(q) = a["query"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
        ensure!(q.len() <= 1024, "Search is too long");
        query["search"] = json!({"query":q,"perPage":20,"maxPages":1,"apiBudget":100});
    }
    Ok(query)
}

pub(super) fn reserve(paths: &IssueFinderPaths, f: &mut Flow, args: &Value) -> Result<Job> {
    ensure!(args.to_string().len() < 32_768, "Action is too large");
    let op = required(args, "op")?;
    let phase = f.meta().phase.clone();
    let run_id = f.meta().run_id.clone();
    let discovery = matches!(
        phase.as_str(),
        "idle" | "candidates" | "assessed" | "blocked"
    );
    if f.cursor == 0 {
        f.profile = fields(&args["profile"], &["techStack", "keywords"]);
    }
    let mut input = fields(
        args,
        &[
            "issue",
            "action",
            "query",
            "repo",
            "profile",
            "mode",
            "message",
            "decision",
            "decisions",
            "decisionProvider",
            "intent",
            "reason",
        ],
    );
    let (tool, label, mut arguments) = match op {
        "scout" if discovery => {
            f.search = search(args)?;
            f.decision_provider = if args["decisions"] == true {
                Some(
                    serde_json::from_value(args["decisionProvider"].clone())
                        .context("Select the configured model provider before searching")?,
                )
            } else {
                None
            };
            f.profile = fields(&args["profile"], &["techStack", "keywords"]);
            if f.decision_provider.is_some() {
                if let Some(intent) = args["intent"].as_str().filter(|s| !s.trim().is_empty()) {
                    ensure!(intent.chars().count() <= 4000, "Ranking intent is too long");
                    f.profile["taskPreferences"] = json!(intent);
                }
            }
            f.meta_mut().title = args["repo"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .or(args["query"].as_str())
                .map(text)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "候选 Issue".into());
            ("scout", "搜索与排序", f.search.clone())
        }
        "more" if discovery && !f.search.is_null() => {
            let last = f
                .view
                .nodes
                .iter()
                .rev()
                .find(|n| n.kind == "scout" || n.kind == "more")
                .context("No previous search")?;
            let next = last
                .data
                .pointer("/output/diagnostics/search/nextPage")
                .and_then(Value::as_u64)
                .context("No more results")?;
            f.search["search"]["page"] = json!(next);
            ("scout", "继续搜索", f.search.clone())
        }
        "assess" | "comments" if discovery => {
            let key = if op == "comments" {
                f.meta().issue.clone()
            } else {
                issue(args)?
            };
            let mut params = json!({"issue":key,"recordRead":false,"refresh":true});
            if op == "comments" {
                let last = f
                    .view
                    .nodes
                    .iter()
                    .rev()
                    .find(|n| n.kind == "assess" || n.kind == "comments")
                    .context("No assessment")?;
                params["commentsPage"] = json!(last
                    .data
                    .pointer("/output/issue/nextCommentsPage")
                    .and_then(Value::as_u64)
                    .context("No more comments")?);
            }
            input["issue"] = json!(key);
            (
                "assess",
                if op == "comments" {
                    "读取后续讨论"
                } else {
                    "评估 Issue"
                },
                params,
            )
        }
        "feedback" if discovery => {
            let key = issue(args)?;
            let candidate = f.view.nodes.iter().any(|n| {
                n.data["output"]["candidates"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|c| {
                        let i = &c["issue"];
                        key == format!(
                            "{}#{}",
                            i["repoFullName"].as_str().unwrap_or(""),
                            i["number"]
                        )
                    })
            });
            ensure!(
                candidate || f.meta().issue == key,
                "Choose a displayed issue"
            );
            (
                "feedback",
                "记录偏好",
                json!({"issue":key,"action":required(args,"action")?}),
            )
        }
        "prepare" if matches!(phase.as_str(), "assessed" | "blocked") => {
            let key = &f.meta().issue;
            ensure!(issue(args)? == *key, "Assess this issue first");
            let last = f
                .view
                .nodes
                .iter()
                .rev()
                .find(|n| {
                    n.kind == "assess"
                        || n.kind == "comments"
                        || n.kind == "prepare" && n.status == "blocked"
                })
                .context("No assessment")?;
            let gate = &last.data["output"]["prepareGate"];
            let mut params = json!({"issue":key, "refresh":true});
            // Session v2 returns evidence only. An exception must follow an
            // actual blocked control prepare, never an inferred score.
            if last.kind == "prepare" {
                ensure!(
                    gate["bypassAvailable"] == true && args["confirm"] == true,
                    "Prepare gate blocked this issue"
                );
                params["allowGateBypass"] = json!(true);
                params["bypassReason"] = json!(required(args, "reason")?);
            }
            let mode = required(args, "mode")?;
            ensure!(
                matches!(mode, "session" | "dispatch"),
                "Choose an execution mode"
            );
            ensure!(
                args.get("checkout").is_none(),
                "Custom checkouts are unavailable"
            );
            f.meta_mut().mode = mode.to_owned();
            ("prepare", "准备工作区", params)
        }
        "session" if phase == "idle" || phase == "session" => {
            let selector = if phase == "idle" {
                json!({"workspace":required(args, "workspace")?})
            } else {
                json!({"inboxId":f.inbox_id})
            };
            ("workspace_status", "读取当前会话工作区", selector)
        }
        "import" if phase == "prepared" || phase == "idle" => {
            if phase == "idle" {
                let id = required(args, "inboxId")?;
                let item = crate::inbox::find_item(paths, id)?;
                f.inbox_id = item.id;
                f.meta_mut().mode = "dispatch".into();
                f.meta_mut().issue = format!("{}#{}", item.repo_full_name, item.issue_number);
            }
            ensure!(
                !f.inbox_id.is_empty()
                    && std::path::Path::new(&f.inbox_id)
                        .file_name()
                        .is_some_and(|name| name == f.inbox_id.as_str()),
                "Invalid inbox id"
            );
            (
                "dispatch_import_handoff",
                "导入工作区与上下文",
                json!({"inboxId":f.inbox_id}),
            )
        }
        "review" | "rejectReview" if phase == "review" => {
            let mut params = json!({"approvalRequestId":f.review_id});
            if op == "review" {
                ("dispatch_review_approve", "批准任务包", params)
            } else {
                params["reason"] = args["reason"].clone();
                ("dispatch_review_reject", "拒绝任务包", params)
            }
        }
        "propose" if phase == "reviewed" => {
            verify_package(paths, f)?;
            (
                "dispatch",
                "创建受管执行提案",
                json!({"issue":f.meta().issue,"agent":"codex","newSession":true}),
            )
        }
        "approve" | "reject" if phase == "proposed" => {
            if op == "approve" {
                verify_package(paths, f)?;
                ("dispatch_approve", "批准执行", json!({"runId":run_id}))
            } else {
                ("dispatch_reject", "拒绝执行", json!({"runId":run_id}))
            }
        }
        "execute" if phase == "approved" => {
            verify_package(paths, f)?;
            (
                "dispatch_execute",
                "启动 Supervisor",
                json!({"runId":run_id}),
            )
        }
        "interrupt" | "steer" | "respond" => worker(paths, f, op, args)?,
        "retry"
            if matches!(
                phase.as_str(),
                "failed" | "partial" | "cancelled" | "rejected" | "disconnected" | "unconfirmed"
            ) && !run_id.is_empty() =>
        {
            verify_package(paths, f)?;
            ensure!(
                args["confirm"] == true,
                "Review the previous workspace before retrying"
            );
            // A retry is a new proposal. Keep the previous run independently addressable.
            input["previousRunId"] = json!(run_id);
            (
                "dispatch",
                "重新提请执行",
                json!({"issue":f.meta().issue,"agent":"codex","newSession":true}),
            )
        }
        "draft" if !f.meta().outcome.is_null() && f.meta().github.is_null() => (
            "github_draft_final_comment",
            "生成 GitHub 评论草稿",
            json!({"runId":run_id}),
        ),
        "approveComment" | "rejectComment" | "post" | "retryPost"
            if !f.interaction_id.is_empty() =>
        {
            let github = &f.meta().github;
            let (tool, label) = match (op, github["status"].as_str()) {
                ("rejectComment", Some("draft")) => ("github_reject_comment", "拒绝评论"),
                ("approveComment", Some("draft")) => ("github_approve_comment", "批准评论"),
                ("post", Some("approved")) if args["confirm"] == true => {
                    ("github_post_comment", "发布 GitHub 评论")
                }
                ("retryPost", Some("failed")) if args["confirm"] == true => {
                    ("github_retry_comment", "重试发布评论")
                }
                _ => bail!("Check the current draft and confirm this action"),
            };
            ensure!(
                op == "rejectComment" || github["redacted"] == false,
                "Cannot approve or post an incomplete preview"
            );
            (tool, label, json!({"interactionId":f.interaction_id}))
        }
        _ => bail!("Action unavailable at this step. Refresh the workflow."),
    };
    let session = matches!(tool, "scout" | "assess");
    if session {
        arguments["profile"] = f.profile.clone();
    }
    let parent = match op {
        "respond" => args["pendingId"].as_str().and_then(|id| f.node(id)),
        "steer" | "interrupt" => f.node(&format!("turn-{}", f.meta().turn_id)),
        "review" | "rejectReview" => f.node(&f.review_id),
        "approve" | "reject" => f
            .view
            .nodes
            .iter()
            .rev()
            .find(|n| n.kind == "approval" && n.data["runId"] == run_id),
        "feedback" => f
            .view
            .nodes
            .iter()
            .rev()
            .find(|n| matches!(n.kind.as_str(), "scout" | "more" | "assess")),
        "import" => f.view.nodes.iter().rev().find(|n| n.kind == "prepare"),
        "approveComment" | "rejectComment" | "post" | "retryPost" => {
            f.view.nodes.iter().rev().find(|n| n.kind == "github")
        }
        _ => None,
    }
    .map(|n| n.id.clone());
    f.begin_action(op, label, json!({"input":input}));
    if let Some(n) = f.view.nodes.last_mut() {
        n.parent_id = parent;
    }
    Ok(Job {
        name: tool,
        session,
        arguments,
        profile: f.profile.clone(),
        decision_provider: f.decision_provider,
    })
}

fn verify_package(paths: &IssueFinderPaths, f: &Flow) -> Result<()> {
    let store = DispatchStore::open(paths.clone())?;
    let issue = store.get_issue_task(&f.task_id)?;
    ensure!(
        !f.package_id.is_empty()
            && issue.current_package_artifact_id.as_ref() == Some(&f.package_id),
        "Task package changed. Review it again."
    );
    if !f.meta().run_id.is_empty() {
        let run = store.get_dispatch_run(&f.meta().run_id)?;
        ensure!(
            run.issue_task_id == issue.id
                && run.package_artifact_id.as_ref() == Some(&f.package_id),
            "Run package changed"
        );
    }
    Ok(())
}

fn record_prepare(paths: &IssueFinderPaths, id: &str, event: &Value) -> Result<()> {
    let kind = required(event, "type")?;
    let at = timestamp(required(event, "timestamp")?);
    Journal::open(paths)?.update(id, |f| {
        let parent = &f.active_node;
        ensure!(
            f.node(parent)
                .is_some_and(|n| n.kind == "prepare" && n.status == "running"),
            "Preparation ended"
        );
        let probe = event["probe"].as_str();
        let key = if let Some(probe) = probe {
            format!("{parent}-probe-{probe}")
        } else {
            format!("{parent}-{kind}")
        };
        let status = match kind {
            "probe_started" => "running",
            "probe_completed" if event["exit_code"] != 0 => "failed",
            "prepare_failed" => "failed",
            "prepare_needs_user" => "blocked",
            "workspace_prepared"
            | "probe_completed"
            | "handoff_written"
            | "probe_written"
            | "agent_policy_written" => "completed",
            _ => "recorded",
        };
        let data = fields(
            event,
            &[
                "issue",
                "message",
                "path",
                "branch",
                "reason",
                "probe",
                "exit_code",
                "duration_ms",
            ],
        );
        let start = f.node(&key).map_or(at, |n| n.at);
        let mut node = Node::new(&key, "prepareEvent", kind, status, start, data).under(parent);
        if kind == "probe_completed" {
            node.end = Some(at);
        }
        f.upsert(node);
        f.emit(json!({"type":"CUSTOM","name":kind,"value":{"nodeId":key}}));
        Ok(())
    })?;
    Ok(())
}

fn complete(
    paths: &IssueFinderPaths,
    f: &mut Flow,
    job: &Job,
    output: &Value,
) -> Result<Option<Job>> {
    let status = required(output, "status")?;

    let node_status = match status {
        "partial" | "no_candidates" => "partial",
        "failed" | "prepare_failed" => "failed",
        "issue_unavailable" | "blocked_by_gate" | "needs_user" => "blocked",
        "queued" | "response_queued" => "queued",
        "rejected" => "rejected",
        _ if status.starts_with("blocked") => "blocked",
        _ => "completed",
    };
    let mut next = None;
    let data = match job.name {
        "scout" => {
            f.profile = fields(
                &output["profile"],
                &["techStack", "keywords", "taskPreferences"],
            );
            f.meta_mut().phase = "candidates".into();
            f.meta_mut().issue.clear();
            fields(
                output,
                &[
                    "status",
                    "candidates",
                    "discoveryCount",
                    "filteredCount",
                    "diagnostics",
                    "apiBudget",
                    "profile",
                ],
            )
        }
        "assess" => {
            f.meta_mut().issue = text(required(&job.arguments, "issue")?);
            f.meta_mut().title = text(required(&output["issue"], "title")?);
            if !output["assessment"].is_object() {
                f.meta_mut().phase = "candidates".into();
            } else {
                f.meta_mut().phase = "assessed".into();
            }
            fields(
                output,
                &[
                    "status",
                    "issue",
                    "assessment",
                    "assessmentError",
                    "issueWarnings",
                    "availability",
                    "decision",
                    "warnings",
                    "competition",
                    "repository",
                    "activity",
                    "reason",
                    "assessmentFetchedAt",
                ],
            )
        }
        "feedback" => {
            f.meta_mut().feedback.insert(
                required(&job.arguments, "issue")?.to_owned(),
                required(&job.arguments, "action")?.to_owned(),
            );
            fields(output, &["status", "issue", "action", "message"])
        }
        "workspace_status" => {
            let key = required(output, "issue")?;
            ensure!(
                f.meta().issue.is_empty() || key.eq_ignore_ascii_case(&f.meta().issue),
                "Workspace issue mismatch"
            );
            f.inbox_id = required(output, "taskId")?.to_owned();
            f.meta_mut().workspace = text(required(&output["workspace"], "path")?);
            f.meta_mut().issue = text(key);
            f.meta_mut().title = text(required(output, "title")?);
            f.meta_mut().phase = "session".into();
            output.clone()
        }
        "prepare" if status == "prepared" => {
            f.inbox_id = required(&output["handoff"], "id")?.to_string();
            f.meta_mut().phase = "prepared".into();
            let mut info = fields(
                output,
                &[
                    "status",
                    "readiness",
                    "gateBypass",
                    "prepareGate",
                    "handoff",
                ],
            );
            info["inboxId"] = json!(f.inbox_id);
            if f.meta().mode == "session" {
                f.meta_mut().phase = "session".into();
                next = Some("session");
            } else {
                next = Some("import");
            }
            info
        }
        "prepare" => {
            if status == "blocked_by_gate" {
                f.meta_mut().phase = "blocked".into();
            }
            if status == "issue_unavailable" {
                f.meta_mut().phase = "candidates".into();
            }
            fields(
                output,
                &[
                    "status",
                    "prepareGate",
                    "failure",
                    "reason",
                    "gateBypass",
                    "error",
                ],
            )
        }
        "dispatch_import_handoff" => {
            let import = &output["packageImport"];
            f.review_id = required(&import["approvalRequest"], "id")?.into();
            f.task_id = required(&import["issueTask"], "id")?.into();
            json!({"status":status,"reviewId":f.review_id})
        }
        "dispatch_review_approve" => {
            next = Some("propose");
            json!({"status":status})
        }
        "dispatch" if status == "pending_approval" => {
            f.meta_mut().run_id = required(&output["dispatchProposal"]["run"], "id")?.into();
            json!({"status":status,"runId":f.meta().run_id})
        }
        "dispatch_approve" if status == "approved" => {
            next = Some("execute");
            json!({"status":status})
        }
        _ => fields(
            output,
            &[
                "status",
                "reason",
                "message",
                "error",
                "approvalRequired",
                "approvalRequestId",
                "issueKey",
                "outboxId",
                "requestId",
            ],
        ),
    };
    f.finish_action(node_status, data);
    projection::refresh(paths, f)?;
    if let Some(op) = next {
        f.checkpoint(super::model::now());
        return reserve(paths, f, &json!({"op":op})).map(Some);
    }
    Ok(None)
}

fn invoke(paths: &IssueFinderPaths, mut config: Config, id: &str, job: &Job) -> Result<Value> {
    if job.name == "workspace_status" {
        return super::workspace::inspect(paths, &job.arguments);
    }
    if job.name == "feedback" {
        let key = required(&job.arguments, "issue")?;
        let action = required(&job.arguments, "action")?;
        let event = match action {
            "read" => RecommendationEventType::Read,
            "dismiss" => RecommendationEventType::Dismissed,
            "restore" => RecommendationEventType::Restored,
            _ => bail!("Unknown feedback action"),
        };
        let message = crate::workflow::record_feedback(paths, key, event)?;
        return Ok(json!({"status":"recorded","issue":key,"action":action,"message":message}));
    }
    // Use the same queue as the CLI with a pinned turn and an observable
    // receipt. Returning from enqueue is not a delivery acknowledgement.
    if matches!(job.name, "dispatch_steer" | "dispatch_interrupt") {
        let args = &job.arguments;
        let receipt = DispatchRuntime::open(paths.clone())?.queue_turn_control(
            required(args, "runId")?,
            Some(required(args, "turnId")?),
            args["message"].as_str(),
        )?;
        return Ok(json!({"status":"queued","outboxId":receipt}));
    }
    if job.name == "scout" {
        // The panel requires an explicit opt-in for this provider, including
        // when continuing a saved search after the CLI config changed.
        if let Some(provider) = job.decision_provider {
            ensure!(
                provider == config.decision.provider && config.decision.candidate_budget > 0,
                "Model provider changed or disabled. Start a new search."
            );
        } else {
            config.decision.candidate_budget = 0;
            config.decision.task_preferences.clear();
        }
    }
    let runtime = if job.session {
        IssueFinderToolRuntime::session(paths.clone(), config)
    } else {
        if job.name == "prepare" || job.name.starts_with("github_") {
            config.github.token = config.resolved_session_github_token().token;
        }
        config.llm.enabled = false;
        if let Some(s) = job.profile.get("techStack") {
            config.profile.tech_stack = serde_json::from_value(s.clone())?;
        }
        if let Some(s) = job.profile.get("keywords") {
            config.profile.keywords = serde_json::from_value(s.clone())?;
        }
        IssueFinderToolRuntime::new(paths.clone(), config)
    };
    let invocation = IssueFinderToolInvocation {
        call_id: format!("panel:{id}"),
        turn_id: None,
        tool_name: format!("issue-finder.{}", job.name),
        arguments: job.arguments.clone(),
    };
    // The dispatch tools include a blocking reqwest writer. Execute their
    // synchronous branch on this blocking thread, outside the async runtime.
    let output = if !job.session && job.name == "prepare" {
        let paths = paths.clone();
        let id = id.to_owned();
        let listener = Box::new(move |event: &Value| {
            if let Err(error) = record_prepare(&paths, &id, event) {
                eprintln!("panel preparation progress: {}", text(&error.to_string()));
            }
        });
        tokio::runtime::Handle::current().block_on(
            crate::prepare_events::PREPARE_PROGRESS.scope(listener, runtime.execute(invocation)),
        )
    } else if !job.session {
        futures::executor::block_on(runtime.execute(invocation))
    } else {
        tokio::runtime::Handle::current().block_on(runtime.execute(invocation))
    };
    if !output.success {
        bail!(
            "{}",
            output
                .structured_content
                .pointer("/error/message")
                .and_then(Value::as_str)
                .unwrap_or(&output.status)
        );
    }
    Ok(output.structured_content)
}

// Run network and git work outside SQLite and the stdio reader. The committed
// reservation is visible to every widget instance even before the tool returns.
pub(super) fn execute(paths: IssueFinderPaths, config: Config, id: String, mut job: Job) {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<()> {
        loop {
            let value = invoke(&paths, config.clone(), &id, &job)?;
            let (_, next) =
                Journal::open(&paths)?.update(&id, |f| complete(&paths, f, &job, &value))?;
            match next {
                Some(next) => job = next,
                None => return Ok(()),
            }
        }
    }))
    .unwrap_or_else(|_| {
        Err(anyhow::anyhow!(
            "Tool stopped unexpectedly. Inspect the task before retrying."
        ))
    });
    if let Err(error) = result {
        let saved = Journal::open(&paths).and_then(|mut db| {
            db.update(&id, |f| {
                f.fail(&format!("{error:#}"));
                Ok(())
            })
        });
        if let Err(error) = saved {
            eprintln!("panel journal: {}", text(&error.to_string()));
        }
    }
}
