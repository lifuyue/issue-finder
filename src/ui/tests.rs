use super::*;
use crate::dispatch::{
    codex_runtime::CodexRuntimeStore, ApprovalStatus, DispatchOutcomeFailureClass,
    DispatchOutcomeKind, DispatchProposalRequest, DispatchRunStatus, DispatchRuntime,
    IssueTaskStatus, NewDispatchRunOutcome, NewIssueTask, TaskIdentity, TaskPackage,
};
use std::path::Path;
use tempfile::tempdir;

fn test_panel(root: &Path) -> Panel {
    let paths = IssueFinderPaths {
        home: root.into(),
        config: root.join("config.toml"),
        cache_dir: root.join("cache"),
        inbox_dir: root.join("inbox"),
        workspaces_dir: root.join("workspaces"),
        reports_dir: root.join("reports"),
    };
    Panel {
        paths,
        config: Config::default(),
        key: "only-in-meta".into(),
        decisions: false,
    }
}

fn running(panel: &Panel) -> Result<(DispatchRuntime, CodexRuntimeStore, String)> {
    let runtime = DispatchRuntime::open(panel.paths.clone())?;
    let store = runtime.store();
    let task = store.upsert_issue_task(NewIssueTask {
        repo_full_name: "owner/project".into(),
        issue_number: 9,
        title: "Parser".into(),
        url: "https://github.com/owner/project/issues/9".into(),
        status: IssueTaskStatus::UserApproved,
        priority: None,
        category: None,
    })?;
    store.write_task_package_artifact(
        &task.id,
        &TaskPackage::new(TaskIdentity {
            repo_full_name: task.repo_full_name,
            issue_number: task.issue_number,
            title: task.title,
            url: task.url,
        }),
    )?;
    let run = runtime
        .propose_dispatch(DispatchProposalRequest {
            issue: task.issue_key,
            agent_id: "codex".into(),
            requested_by: "test".into(),
            selected_thread_id: None,
            new_session: true,
        })?
        .run;
    runtime.resolve_dispatch_approval(&run.id, ApprovalStatus::Approved)?;
    store.claim_dispatch_run_for_execution(&run.id)?;
    store.set_dispatch_run_thread(&run.id, "worker")?;
    store.set_dispatch_run_runtime_progress(&run.id, "turn-a", 1)?;
    store.update_dispatch_run_status(&run.id, DispatchRunStatus::Running, None)?;
    let native = CodexRuntimeStore::open(&panel.paths)?;
    native.upsert_thread(&json!({"id":"worker","cwd":"/not-an-input"}))?;
    Ok((runtime, native, run.id))
}

#[test]
fn attach_filters_turns_and_credentials_and_reconciles_lag_without_claiming_success() -> Result<()>
{
    let tmp = tempdir()?;
    let panel = test_panel(tmp.path());
    let (runtime, native, id) = running(&panel)?;
    for line in include_str!("../../tests/fixtures/panel/runtime.jsonl").lines() {
        let event: Value = serde_json::from_str(line)?;
        native.project_notification(
            event["method"].as_str().unwrap(),
            &event["params"],
            "lossless",
        )?;
    }
    native.upsert_item(
        "worker",
        Some("turn-a"),
        &json!({
            "id":"first","type":"commandExecution","command":"cargo test","exitCode":0,
            "status":"completed","aggregatedOutput":"test result: ok\nset PASSWORD=PASS_SENTINEL\n"
        }),
    )?;
    let (public, view) = panel.call("issue_panel_open", json!({"runId":id}))?;
    assert_eq!(
        public["phase"], "running",
        "a completed turn is not a domain outcome"
    );
    assert!(public["outcome"].is_null());
    assert!(!public.to_string().contains("only-in-meta"));
    let nodes = view["snapshot"]["nodes"].as_array().unwrap();
    let commands = nodes
        .iter()
        .filter(|n| n["kind"] == "command")
        .collect::<Vec<_>>();
    assert_eq!(commands.len(), 2);
    for c in &commands {
        assert_eq!(c["status"], "completed");
        assert_eq!(c["parentId"], "turn-turn-a");
    }
    assert!(commands.iter().any(|c| c["data"]["recovered"] == true));
    assert_eq!(view["snapshot"]["meta"]["tokens"], 310);
    let workflow = view["workflowId"].as_str().unwrap();
    let db = Journal::open(&panel.paths)?;
    let frames = db.frames(workflow, 0, None)?;
    assert!(!frames.to_string().contains("SENTINEL"));
    assert!(frames.to_string().contains("runtime/lagged"));
    assert!(frames.to_string().contains("redacted"));
    assert!(frames.to_string().contains("turn/diff/updated"));
    let ends: Vec<_> = frames["frames"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|f| f["events"].as_array().unwrap())
        .filter(|e| e["type"] == "TOOL_CALL_END")
        .map(|e| e["toolCallId"].clone())
        .collect();
    assert_eq!(
        ends,
        vec![json!("item-turn-a-second"), json!("item-turn-a-first")]
    );
    let again = panel
        .call(
            "issue_panel_sync",
            json!({"workflowId":workflow,"after":view["cursor"]}),
        )?
        .1;
    assert_eq!(again["frames"], json!([]));

    runtime
        .store()
        .record_dispatch_run_outcome(NewDispatchRunOutcome {
            run_id: id.clone(),
            idempotency_key: "fixture-9".into(),
            outcome_kind: DispatchOutcomeKind::Failed,
            failure_class: Some(DispatchOutcomeFailureClass::ValidationFailed),
            failure_detail: Some("another required check failed".into()),
            task_class: None,
            validation_outcome: None,
            result_artifact_id: None,
            metadata_json: json!({}),
        })?;
    let reopened = test_panel(tmp.path());
    let (summary, done) = reopened.call("issue_panel_open", json!({"runId":id}))?;
    assert_eq!(summary["phase"], "failed");
    assert_eq!(done["workflowId"], workflow);
    let start = view["cursor"].as_i64().unwrap();
    assert!(done["cursor"].as_i64().unwrap() > start);
    assert_eq!(db.frames(workflow, 0, Some(start))?, frames);
    Ok(())
}

#[tokio::test]
async fn losing_supervisor_cannot_replace_the_owner_or_record_a_run_failure() -> Result<()> {
    let tmp = tempdir()?;
    let panel = test_panel(tmp.path());
    let (runtime, _, id) = running(&panel)?;
    let store = runtime.store();
    let owner = store.get_dispatch_run(&id)?.supervisor_pid;
    let duplicate = crate::dispatch::RunSupervisor::new(panel.paths.clone());
    assert!(duplicate.run(&id).await.is_err());
    assert!(store.list_dispatch_failures_for_run(&id)?.is_empty());
    // A late parent process can still observe the running task after spawn.
    let after = store.set_dispatch_run_supervisor_pid(&id, 42)?;
    assert_eq!(after.supervisor_pid, owner);
    assert_eq!(after.status, DispatchRunStatus::Running);
    Ok(())
}

#[test]
fn reconnected_turn_uses_the_runtime_record_without_inventing_an_outcome() -> Result<()> {
    let tmp = tempdir()?;
    let panel = test_panel(tmp.path());
    let (_, native, id) = running(&panel)?;
    native.project_notification(
        "turn/started",
        &json!({
            "threadId":"worker","turn":{"id":"turn-a","status":"inProgress"}
        }),
        "lossless",
    )?;
    let mut db = Journal::open(&panel.paths)?;
    let before = db.attach(&id, |f| projection::refresh(&panel.paths, f))?;
    native.upsert_turn("worker", &json!({"id":"turn-a","status":"completed"}))?;
    native.project_notification(
        "runtime/reconnected",
        &json!({"threadId":"worker"}),
        "lossless",
    )?;
    let after = db.attach(&id, |f| projection::refresh(&panel.paths, f))?;
    let turn = after.node("turn-turn-a").unwrap();
    assert_eq!(turn.status, "completed");
    assert_eq!(turn.data["recovered"], true);
    assert!(after.meta().outcome.is_null());
    assert!(db
        .frames(&after.meta().id, before.cursor, None)?
        .to_string()
        .contains("STEP_FINISHED"));
    Ok(())
}

#[test]
fn repeated_clicks_across_instances_and_stale_approval_do_not_run_twice() -> Result<()> {
    let tmp = tempdir()?;
    let panel = test_panel(tmp.path());
    let mut a = Journal::open(&panel.paths)?;
    let mut b = Journal::open(&panel.paths)?;
    let click = json!({"requestId":"human-click-1","op":"scout"});
    let (f, job) = a.claim(&click, |flow| action::reserve(&panel.paths, flow, &click))?;
    assert!(job.is_some());
    let (same, duplicate) = b.claim::<()>(&click, |_| panic!("duplicate action"))?;
    assert!(duplicate.is_none());
    assert_eq!(same.meta().id, f.meta().id);
    assert!(b
        .claim::<()>(
            &json!({"requestId":"human-click-1","op":"post"}),
            |_| panic!()
        )
        .is_err());
    let stale =
        json!({"requestId":"human-click-2","workflowId":f.meta().id,"version":f.meta().version});
    assert!(b.claim::<()>(&stale, |_| panic!("busy")).is_err());
    a.update(&f.meta().id, |f| {
        f.finish_action("completed", json!({}));
        f.close(None);
        Ok(())
    })?;
    assert!(b.claim::<()>(&stale, |_| panic!("out of date")).is_err());
    assert!(panel.call("issue_panel_action", click).is_err());
    Ok(())
}

#[test]
fn response_must_belong_to_active_run_and_turn_and_cannot_grant_permanent_permission() -> Result<()>
{
    let tmp = tempdir()?;
    let panel = test_panel(tmp.path());
    let (_, native, id) = running(&panel)?;
    for (name, turn) in [("own", "turn-a"), ("old", "turn-b")] {
        native.record_server_request(name,"epoch",&json!(1),"item/commandExecution/requestApproval",
            &json!({"threadId":"worker","turnId":turn,"command":"cargo test","cwd":"/fixture","availableDecisions":["accept","decline"]}))?;
    }
    let mut db = Journal::open(&panel.paths)?;
    let mut f = db.attach(&id, |f| projection::refresh(&panel.paths, f))?;
    assert_eq!(f.meta().pending.len(), 1);
    assert!(db
        .frames(&f.meta().id, 0, None)?
        .to_string()
        .contains("interrupts"));
    let mut args = json!({"op":"respond","pendingId":"old","decision":"accept"});
    assert!(action::reserve(&panel.paths, &mut f, &args).is_err());
    args["pendingId"] = json!("own");
    args["decision"] = json!("acceptForSession");
    assert!(action::reserve(&panel.paths, &mut f, &args).is_err());
    args["decision"] = json!("accept");
    native.queue_pending_response("own", &json!({"decision":"decline"}))?;
    assert!(action::reserve(&panel.paths, &mut f, &args).is_err());
    assert_eq!(native.ready_responses()?.len(), 1);
    Ok(())
}

#[test]
fn cursor_pages_remain_contiguous_when_the_panel_is_closed_during_many_events() -> Result<()> {
    let tmp = tempdir()?;
    let panel = test_panel(tmp.path());
    let mut db = Journal::open(&panel.paths)?;
    let (f, _) = db.claim(&json!({"requestId":"first-click"}), |f| {
        f.start();
        Ok(())
    })?;
    for _ in 0..73 {
        db.update(&f.meta().id, |f| {
            f.meta_mut().attempt += 1;
            Ok(())
        })?;
    }
    drop(db);
    let db = Journal::open(&panel.paths)?;
    let first = db.frames(&f.meta().id, 0, None)?;
    let second = db.frames(&f.meta().id, 64, None)?;
    let cursors = first["frames"]
        .as_array()
        .unwrap()
        .iter()
        .chain(second["frames"].as_array().unwrap())
        .map(|v| v["cursor"].as_i64().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(cursors, (1..=74).collect::<Vec<_>>());
    assert!(db.frames(&f.meta().id, 75, None).is_err());
    Ok(())
}

#[test]
fn environment_commands_and_secret_files_are_hidden_in_every_frame() -> Result<()> {
    let tmp = tempdir()?;
    let panel = test_panel(tmp.path());
    let (_, native, id) = running(&panel)?;
    for (kind, payload) in [
        (
            "item/started",
            json!({"item":{"type":"commandExecution","id":"env","command":"/bin/zsh -lc 'printenv PRIVATE_VALUE'"}}),
        ),
        (
            "item/commandExecution/outputDelta",
            json!({"itemId":"env","delta":"SENTINEL_RAW\n"}),
        ),
        (
            "item/completed",
            json!({"item":{"type":"commandExecution","id":"env","command":"/bin/zsh -lc 'printenv PRIVATE_VALUE'","exitCode":0,"aggregatedOutput":"SENTINEL_RAW"}}),
        ),
        (
            "turn/diff/updated",
            json!({"diff":"diff --git a/.env.local b/.env.local\n+value SENTINEL_FILE\n"}),
        ),
        (
            "item/started",
            json!({"item":{"type":"fileChange","id":"secret","changes":[{"path":"/tmp/.env"}]}}),
        ),
        (
            "item/fileChange/outputDelta",
            json!({"itemId":"secret","delta":"SENTINEL_FILE\n"}),
        ),
        (
            "item/completed",
            json!({"item":{"type":"fileChange","id":"secret","changes":[{"path":"/tmp/.env","diff":"+value SENTINEL_FILE"}]}}),
        ),
        (
            "item/completed",
            json!({"item":{"type":"commandExecution","id":"other","command":"test-runner","aggregatedOutput":"test passed\nUNRELATED_SETTING=SENTINEL_ENV\n"}}),
        ),
    ] {
        let mut event = payload;
        event["threadId"] = json!("worker");
        event["turnId"] = json!("turn-a");
        native.project_notification(kind, &event, "lossless")?;
    }
    let mut db = Journal::open(&panel.paths)?;
    let f = db.attach(&id, |f| projection::refresh(&panel.paths, f))?;
    let frames = db.frames(&f.meta().id, 0, None)?.to_string();
    assert!(frames.contains("test passed"));
    assert!(frames.contains("suppressed"));
    for value in ["SENTINEL_RAW", "SENTINEL_FILE", "SENTINEL_ENV"] {
        assert!(!frames.contains(value), "exposed {value}");
    }
    assert!(!redact::clean(
        json!({"accessToken":"SENTINEL","foo_SECRET":"SENTINEL","inputTokens":17})
    )
    .to_string()
    .contains("SENTINEL"));
    Ok(())
}

#[test]
fn worker_controls_stay_on_the_confirmed_turn_and_acknowledgements_are_durable() -> Result<()> {
    let tmp = tempdir()?;
    let panel = test_panel(tmp.path());
    let (runtime, native, id) = running(&panel)?;
    native.project_notification(
        "turn/started",
        &json!({"threadId":"worker","turn":{"id":"turn-a","status":"inProgress"}}),
        "lossless",
    )?;
    native.record_server_request("question","e1",&json!(1),"item/tool/requestUserInput",
        &json!({"threadId":"worker","turnId":"turn-a","questions":[{"id":"q","question":"Choose","options":[{"label":"Yes"},{"label":"No"}]}]}))?;
    let mut db = Journal::open(&panel.paths)?;
    let flow = db.attach(&id, |f| projection::refresh(&panel.paths, f))?;
    let wf = &flow.meta().id;
    db.update(wf, |f| {
        let mut args = json!({"op":"respond","pendingId":"question","answers":{"q":"wrong"}});
        assert!(action::reserve(&panel.paths, f, &args).is_err());
        args["answers"]["q"] = json!("Yes");
        action::reserve(&panel.paths, f, &args)?;
        native.queue_pending_response("question", &json!({"answers":{"q":{"answers":["Yes"]}}}))?;
        f.finish_action("queued", json!({"requestId":"question"}));
        projection::refresh(&panel.paths, f)
    })?;
    let queued = db.update(wf, |f| projection::refresh(&panel.paths, f))?.0;
    assert!(queued.meta().pending.is_empty());
    assert_eq!(queued.node("question").unwrap().status, "queued");
    let response = queued.view.nodes.last().unwrap();
    assert_eq!(response.parent_id.as_deref(), Some("question"));
    native.resolve_server_request("question", &json!({"answers":{"q":{"answers":["Yes"]}}}))?;
    let ack = db.update(wf, |f| projection::refresh(&panel.paths, f))?.0;
    assert_eq!(ack.node(&response.id).unwrap().status, "resolved");
    let rid = runtime.queue_turn_control(&id, Some("turn-a"), Some("verify the tests"))?;
    let other = runtime.queue_turn_control(&id, Some("turn-a"), Some("check scope"))?;
    assert_ne!(
        native.outbox_entry(&rid)?.unwrap().payload["clientUserMessageId"],
        native.outbox_entry(&other)?.unwrap().payload["clientUserMessageId"]
    );
    assert!(runtime
        .queue_turn_control(&id, Some("turn-b"), None)
        .is_err());
    let interrupt = runtime.queue_turn_control(&id, Some("turn-a"), None)?;
    assert_eq!(
        runtime.queue_turn_control(&id, Some("turn-a"), None)?,
        interrupt
    );
    native.upsert_turn("worker", &json!({"id":"turn-a","status":"completed"}))?;
    assert!(runtime
        .queue_turn_control(&id, Some("turn-a"), Some("late"))
        .is_err());
    Ok(())
}

#[test]
fn a_late_native_message_after_a_question_has_a_valid_run_and_no_duplicate_prompt() -> Result<()> {
    let tmp = tempdir()?;
    let panel = test_panel(tmp.path());
    let (_, native, id) = running(&panel)?;
    native.project_notification(
        "turn/started",
        &json!({"threadId":"worker","turn":{"id":"turn-a","status":"inProgress"}}),
        "lossless",
    )?;
    native.record_candidate_user_request(
        "clarification",
        Some("worker"),
        Some("turn-a"),
        &json!({"runId":id,"summary":"Choose a file"}),
    )?;
    let mut db = Journal::open(&panel.paths)?;
    let initial = db.attach(&id, |f| projection::refresh(&panel.paths, f))?;
    for (method, params) in [
        (
            "item/started",
            json!({"threadId":"worker","turnId":"turn-a","item":{"id":"msg","type":"agentMessage","text":""}}),
        ),
        (
            "item/completed",
            json!({"threadId":"worker","turnId":"turn-a","item":{"id":"msg","type":"agentMessage","text":"Which file?"}}),
        ),
        (
            "turn/completed",
            json!({"threadId":"worker","turn":{"id":"turn-a","status":"completed"}}),
        ),
    ] {
        native.project_notification(method, &params, "lossless")?;
        db.update(&initial.meta().id, |f| projection::refresh(&panel.paths, f))?;
    }
    let after = db.attach(&id, |f| projection::refresh(&panel.paths, f))?;
    assert_eq!(after.meta().pending.len(), 1);
    assert_eq!(
        after
            .view
            .nodes
            .iter()
            .filter(|n| n.kind == "request")
            .count(),
        1
    );
    let page = db.frames(&after.meta().id, 0, None)?;
    let mut active = false;
    for event in page["frames"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|f| f["events"].as_array().unwrap())
    {
        match event["type"].as_str().unwrap() {
            "RUN_STARTED" => {
                assert!(!active);
                active = true;
            }
            "RUN_FINISHED" => {
                assert!(active);
                assert_eq!(event["outcome"]["type"], "interrupt");
                active = false;
            }
            _ => assert!(active, "event outside an AG-UI run: {event}"),
        }
    }
    assert!(!active);
    Ok(())
}
