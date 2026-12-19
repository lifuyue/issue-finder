//! Exercise the installed transport shape through a real stdio process. All
//! credentials and HTTP traffic are local fixtures scoped to the child only.
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    path::Path,
    process::{Child, ChildStdout, Command, Stdio},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use anyhow::{Context, Result};
use issue_finder::{
    dispatch::{
        ApprovalStatus, DispatchOutcomeKind, DispatchRunStatus, DispatchRuntime,
        DispatchValidationOutcome, IssueTaskStatus, NewArtifact, NewDispatchRun,
        NewDispatchRunOutcome, NewIssueTask,
    },
    paths::IssueFinderPaths,
};
use serde_json::{json, Value};

struct Host {
    child: Child,
    reader: BufReader<ChildStdout>,
    id: usize,
}
impl Host {
    fn start(home: &Path, url: &str) -> Result<Self> {
        let mut child = Command::new(env!("CARGO_BIN_EXE_issue-finder"))
            .args(["mcp", "--profile", "panel"])
            .env_clear()
            .env("HOME", home)
            .env("ISSUE_FINDER_HOME", home)
            .env("ISSUE_FINDER_GITHUB_API_BASE", url)
            .env("GITHUB_TOKEN", "test-token")
            .env("ISSUE_FINDER_PANEL_HTML", home.join("app.html"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let reader = BufReader::new(child.stdout.take().unwrap());
        Ok(Self {
            child,
            reader,
            id: 0,
        })
    }
    fn rpc(&mut self, method: &str, params: Value) -> Result<Value> {
        self.id += 1;
        writeln!(
            self.child.stdin.as_mut().unwrap(),
            "{}",
            json!({"jsonrpc":"2.0","id":self.id,"method":method,"params":params})
        )?;
        let mut line = String::new();
        self.reader.read_line(&mut line)?;
        let reply: Value = serde_json::from_str(&line)?;
        assert_eq!(reply["id"], self.id);
        assert!(reply["error"].is_null(), "{reply}");
        Ok(reply["result"].clone())
    }
    fn tool(&mut self, name: &str, args: &Value) -> Result<Value> {
        self.rpc(
            "tools/call",
            json!({"name":format!("issue_panel_{name}"),"arguments":args}),
        )
    }
    fn wait(&mut self, flow: &Value) -> Result<Value> {
        let start = Instant::now();
        loop {
            let r = self.tool("sync", &json!({"workflowId":flow}))?;
            assert_eq!(r["isError"], false, "{r}");
            let p = &r["_meta"]["panel"];
            if p["snapshot"]["meta"]["busy"] == false {
                return Ok(p.clone());
            }
            assert!(start.elapsed() < Duration::from_secs(8), "stalled action");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}
impl Drop for Host {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn seed(root: &Path) -> Result<String> {
    let paths = IssueFinderPaths {
        home: root.into(),
        config: root.join("config.toml"),
        cache_dir: root.join("cache"),
        inbox_dir: root.join("inbox"),
        workspaces_dir: root.join("workspaces"),
        reports_dir: root.join("reports"),
    };
    let runtime = DispatchRuntime::open(paths)?;
    let store = runtime.store();
    let task = store.upsert_issue_task(NewIssueTask {
        repo_full_name: "owner/project".into(),
        issue_number: 17,
        title: "Parser".into(),
        url: "https://github.com/owner/project/issues/17".into(),
        status: IssueTaskStatus::UserApproved,
        priority: None,
        category: None,
    })?;
    let run = store.create_dispatch_run(NewDispatchRun {
        issue_task_id: task.id.clone(),
        agent_id: "codex".into(),
        status: DispatchRunStatus::Succeeded,
        approval_state: ApprovalStatus::Approved,
        requested_by: "test".into(),
        selected_thread_id: None,
    })?;
    let artifact = store.write_artifact(
        NewArtifact {
            issue_task_id: Some(task.id),
            run_id: Some(run.id.clone()),
            kind: "fix_result".into(),
            content_type: "application/json".into(),
            metadata_json: json!({}),
        },
        br#"{"suggestedGitHubReply":"Focused validation passed."}"#,
    )?;
    store.set_dispatch_run_result_artifact(&run.id, &artifact.id)?;
    store.record_dispatch_run_outcome(NewDispatchRunOutcome {
        run_id: run.id.clone(),
        idempotency_key: "fixture".into(),
        outcome_kind: DispatchOutcomeKind::Success,
        failure_class: None,
        failure_detail: None,
        task_class: None,
        validation_outcome: Some(DispatchValidationOutcome::Passed),
        result_artifact_id: Some(artifact.id),
        metadata_json: json!({}),
    })?;
    Ok(run.id)
}

#[test]
fn private_metadata_reopen_explicit_approval_and_at_most_one_publication() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let root = tmp.path();
    let run = seed(root)?;
    std::fs::write(root.join("app.html"), "<p>test widget</p>")?;
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let base = format!("http://{}", listener.local_addr()?);
    let posts = Arc::new(AtomicUsize::new(0));
    let count = posts.clone();
    let handler = std::thread::spawn(move || -> Result<String> {
        let (mut stream, _) = listener.accept()?;
        count.fetch_add(1, Ordering::SeqCst);
        stream.set_read_timeout(Some(Duration::from_secs(3)))?;
        let mut reader = BufReader::new(stream.try_clone()?);
        let mut headers = String::new();
        while reader.read_line(&mut headers)? > 0 && !headers.ends_with("\r\n\r\n") {}
        assert!(headers.starts_with("POST /repos/owner/project/issues/17/comments "));
        let length = headers
            .to_ascii_lowercase()
            .lines()
            .find_map(|l| {
                l.strip_prefix("content-length: ")
                    .and_then(|n| n.parse::<usize>().ok())
            })
            .context("missing content length")?;
        let mut bytes = vec![0; length];
        reader.read_exact(&mut bytes)?;
        let response =
            r#"{"id":31,"html_url":"https://github.com/owner/project/issues/17#issuecomment-31"}"#;
        write!(stream,"HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}",response.len())?;
        Ok(serde_json::from_slice::<Value>(&bytes)?["body"]
            .as_str()
            .unwrap()
            .to_string())
    });

    let mut host = Host::start(root, &base)?;
    let hello = host.rpc("initialize", json!({"protocolVersion":"2025-06-18"}))?;
    assert_eq!(hello["protocolVersion"], "2025-06-18");
    let tools = host.rpc("tools/list", json!({}))?;
    let specs = tools["tools"].as_array().unwrap();
    assert_eq!(
        specs
            .iter()
            .find(|s| s["name"] == "issue_panel_action")
            .unwrap()["_meta"]["ui"]["visibility"],
        json!(["app"])
    );
    let meta = &specs
        .iter()
        .find(|s| s["name"] == "issue_panel_open")
        .unwrap()["_meta"];
    assert!(meta["openai/ui"]["entrypoints"]
        .as_array()
        .unwrap()
        .contains(&json!({"type":"thread"})));
    let uri = &meta["ui"]["resourceUri"];
    let resource = host.rpc("resources/read", json!({"uri":uri}))?;
    assert_eq!(
        resource["contents"][0]["_meta"]["openai/ui"]["preferredDisplayMode"],
        "fullscreen"
    );
    assert_eq!(
        resource["contents"][0]["mimeType"],
        "text/html;profile=mcp-app"
    );
    let opened = host.tool("open", &json!({"runId":run}))?;
    assert!(!opened["structuredContent"].to_string().contains("panelKey"));
    let p = &opened["_meta"]["panel"];
    let flow = p["workflowId"].clone();
    let request = |op: &str, p: &Value| {
        json!({"requestId":format!("gesture-{op}"),"panelKey":p["panelKey"],
        "workflowId":flow,"op":op,"version":p["snapshot"]["meta"]["version"]})
    };
    let draft = request("draft", p);
    assert_eq!(host.tool("action", &draft)?["isError"], false);
    let p = host.wait(&flow)?;
    let body = p["snapshot"]["meta"]["github"]["body"]
        .as_str()
        .context("missing draft")?
        .to_string();
    assert!(body.contains("Focused validation passed."));
    assert_eq!(host.tool("action", &request("post", &p))?["isError"], true);
    let approval = request("approveComment", &p);
    assert_eq!(host.tool("action", &approval)?["isError"], false);
    assert_eq!(host.tool("action", &approval)?["isError"], false);
    let p = host.wait(&flow)?;
    assert_eq!(p["snapshot"]["meta"]["github"]["status"], "approved");
    assert_eq!(posts.load(Ordering::SeqCst), 0);
    drop(host);
    let mut host = Host::start(root, &base)?;
    let old = request("post", &p);
    assert_eq!(host.tool("action", &old)?["isError"], true);
    let p = host.wait(&flow)?;
    assert_eq!(host.tool("action", &request("post", &p))?["isError"], true);
    let mut post = request("post", &p);
    post["confirm"] = json!(true);
    assert_eq!(host.tool("action", &post)?["isError"], false);
    assert_eq!(host.tool("action", &post)?["isError"], false);
    let p = host.wait(&flow)?;
    assert_eq!(
        p["snapshot"]["meta"]["github"]["status"], "posted",
        "{}",
        p["snapshot"]["nodes"]
    );
    assert_eq!(host.tool("action", &post)?["isError"], false);
    assert_eq!(posts.load(Ordering::SeqCst), 1);
    assert_eq!(handler.join().unwrap()?, body);
    Ok(())
}
