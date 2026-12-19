use std::fs;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

use chrono::Utc;
use issue_finder::config::Config;
use issue_finder::github::GitHubIssue;
use issue_finder::github_enrichment::EnrichedIssue;
use issue_finder::handoff::handoff_id;
use issue_finder::inbox::{load_index, InboxStatus};
use issue_finder::paths::IssueFinderPaths;
use issue_finder::recommendation::RecommendationAssessment;
use issue_finder::value_scoring::{
    RankedValueIssue, RecommendationCategory, ScoreBand, ValueAssessment,
};
use issue_finder::workflow::{self, prepare_value_issue_with_options, PrepareOptions};
use issue_finder::workspace::{git_available, prepare_workspace};
use tempfile::tempdir;

#[test]
fn prepares_existing_local_git_workspace() {
    assert!(
        git_available(),
        "git is required for workspace integration tests"
    );

    let dir = tempdir().unwrap();
    let paths = test_paths(dir.path());
    paths.ensure_layout().unwrap();
    let remote = create_remote_repo(dir.path());
    clone_into_workspace(&remote, &paths, "owner/success");

    let issue = issue("owner/success", 11);
    let workspace = prepare_workspace(&paths, &issue).unwrap();

    assert_eq!(workspace.info.default_branch, "main");
    assert_eq!(workspace.info.branch, "issue-finder/11-fix-rust-cli-parser");
    assert!(!workspace.info.dirty);
    assert!(workspace
        .scan
        .candidate_files
        .iter()
        .any(|file| file.path == "src/lib.rs"));
    assert!(workspace
        .scan
        .validation_commands
        .iter()
        .any(|command| command.command == "cargo test"));
}

#[test]
fn dirty_workspace_is_preserved_without_branch_switch() {
    assert!(
        git_available(),
        "git is required for workspace integration tests"
    );

    let dir = tempdir().unwrap();
    let paths = test_paths(dir.path());
    paths.ensure_layout().unwrap();
    let remote = create_remote_repo(dir.path());
    clone_into_workspace(&remote, &paths, "owner/dirty");
    let workspace_path = paths.workspace_path_for("owner/dirty");
    let unrelated = workspace_path.join("local-notes.txt");
    let local_contents = "uncommitted user work\n";
    fs::write(&unrelated, local_contents).unwrap();
    let branch_before = git_output(&workspace_path, &["branch", "--show-current"]);

    let workspace = prepare_workspace(&paths, &issue("owner/dirty", 13)).unwrap();

    assert!(workspace.info.dirty);
    assert_eq!(branch_before, "main");
    assert_eq!(workspace.info.branch, branch_before);
    assert_eq!(
        git_output(&workspace_path, &["branch", "--show-current"]),
        branch_before
    );
    assert_eq!(fs::read_to_string(&unrelated).unwrap(), local_contents);
    assert!(workspace.warnings.iter().any(|warning| {
        warning == "Workspace has local changes; Issue Finder did not reset or overwrite it"
    }));
    assert!(!workspace_path
        .join(".git/refs/heads/issue-finder/13-fix-rust-cli-parser")
        .exists());
}

#[tokio::test]
async fn dirty_workspace_prepare_stops_with_needs_user_before_handoff() {
    assert!(
        git_available(),
        "git is required for workspace integration tests"
    );

    let dir = tempdir().unwrap();
    let paths = test_paths(dir.path());
    paths.ensure_layout().unwrap();
    let remote = create_remote_repo(dir.path());
    clone_into_workspace(&remote, &paths, "owner/dirty-prepare");
    let workspace_path = paths.workspace_path_for("owner/dirty-prepare");
    let unrelated = workspace_path.join("local-notes.txt");
    fs::write(&unrelated, "uncommitted user work\n").unwrap();
    let issue = issue("owner/dirty-prepare", 14);

    let outcome = prepare_value_issue_with_options(
        &paths,
        &Config::default(),
        ranked_value(issue.clone(), 82, 72),
        PrepareOptions {
            explicit_prepare: true,
            gate_bypass_reason: None,
            recommendation_source: None,
        },
    )
    .await
    .unwrap();

    let workflow::PrepareOutcome::NeedsUser(item) = outcome else {
        panic!("dirty workspace must stop with needs_user");
    };
    assert!(item.reason.contains("unrelated local changes"));
    assert_eq!(
        fs::read_to_string(&unrelated).unwrap(),
        "uncommitted user work\n"
    );
    assert_eq!(
        git_output(&workspace_path, &["branch", "--show-current"]),
        "main"
    );
    assert!(load_index(&paths).unwrap().items.is_empty());
    let inbox_item = paths.inbox_item_dir(&handoff_id(&issue));
    assert!(!inbox_item.join("handoff.json").exists());
    assert!(!inbox_item.join("CODEX.md").exists());
    let events = fs::read_to_string(inbox_item.join("prepare-events.jsonl")).unwrap();
    assert!(events.contains("\"type\":\"prepare_needs_user\""));
    let workspace_event = events
        .lines()
        .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
        .find(|event| event["type"] == "workspace_prepared")
        .unwrap();
    assert_eq!(workspace_event["branch"], "main");
}

#[test]
fn workspace_prepare_fails_when_issue_finder_branch_cannot_be_created() {
    assert!(
        git_available(),
        "git is required for workspace integration tests"
    );

    let dir = tempdir().unwrap();
    let paths = test_paths(dir.path());
    paths.ensure_layout().unwrap();
    let remote = create_remote_repo(dir.path());
    clone_into_workspace(&remote, &paths, "owner/conflict");

    let workspace = paths.workspace_path_for("owner/conflict");
    run_git(&workspace, &["checkout", "-b", "issue-finder"]);
    run_git(&workspace, &["checkout", "main"]);

    let error = prepare_workspace(&paths, &issue("owner/conflict", 12))
        .unwrap_err()
        .to_string();
    assert!(error.contains("git checkout -b issue-finder/12-fix-rust-cli-parser"));
}

#[tokio::test]
async fn daily_continues_after_single_prepare_failure() {
    assert!(
        git_available(),
        "git is required for workspace integration tests"
    );

    let dir = tempdir().unwrap();
    let paths = test_paths(dir.path());
    paths.ensure_layout().unwrap();
    let remote = create_remote_repo(dir.path());
    clone_into_workspace(&remote, &paths, "owner/success");
    fs::create_dir_all(paths.workspace_path_for("owner/fail")).unwrap();

    let config = Config::default();
    let success = issue("owner/success", 1);
    let failure = issue("owner/fail", 2);
    let ranked = vec![ranked_value(success, 72, 60), ranked_value(failure, 70, 55)];

    let (report, _) = workflow::daily_from_ranked(&paths, &config, ranked, 2, 2)
        .await
        .unwrap();

    assert_eq!(report.prepared.len(), 1);
    assert_eq!(report.failed.len(), 1);
    assert!(PathBuf::from(&report.prepared[0].codex_md_path).exists());

    let index = load_index(&paths).unwrap();
    assert!(index
        .items
        .iter()
        .any(|item| item.status == InboxStatus::Ready));
    assert!(index
        .items
        .iter()
        .any(|item| item.status == InboxStatus::PrepareFailed));
}

#[tokio::test]
async fn daily_skips_low_attention_triage_candidates() {
    assert!(
        git_available(),
        "git is required for workspace integration tests"
    );

    let dir = tempdir().unwrap();
    let paths = test_paths(dir.path());
    paths.ensure_layout().unwrap();
    let remote = create_remote_repo(dir.path());
    clone_into_workspace(&remote, &paths, "owner/lowgate");
    clone_into_workspace(&remote, &paths, "owner/success");

    let config = Config::default();
    let low_gate = ranked_value(issue("owner/lowgate", 5), 35, 20);
    let success = ranked_value(issue("owner/success", 6), 70, 55);
    let (report, _) = workflow::daily_from_ranked(&paths, &config, vec![low_gate, success], 2, 1)
        .await
        .unwrap();

    assert_eq!(report.prepared.len(), 1);
    assert_eq!(report.prepared[0].repo_full_name, "owner/success");
}

#[tokio::test]
async fn daily_continues_after_single_output_write_failure() {
    assert!(
        git_available(),
        "git is required for workspace integration tests"
    );

    let dir = tempdir().unwrap();
    let paths = test_paths(dir.path());
    paths.ensure_layout().unwrap();
    let remote = create_remote_repo(dir.path());
    clone_into_workspace(&remote, &paths, "owner/failwrite");
    clone_into_workspace(&remote, &paths, "owner/success");

    let config = Config::default();
    let failwrite = issue("owner/failwrite", 3);
    let success = issue("owner/success", 4);
    fs::write(
        paths.inbox_item_dir(&handoff_id(&failwrite)),
        "not a directory",
    )
    .unwrap();
    let ranked = vec![
        ranked_value(failwrite, 70, 55),
        ranked_value(success, 70, 55),
    ];

    let (report, report_path) = workflow::daily_from_ranked(&paths, &config, ranked, 2, 2)
        .await
        .unwrap();

    assert_eq!(report.prepared.len(), 1);
    assert_eq!(report.failed.len(), 1);
    assert!(fs::read_to_string(report_path)
        .unwrap()
        .contains("Failed preparation count: 1"));
}

#[tokio::test]
async fn explicit_prepare_writes_low_execution_warning_and_assessment_fields() {
    assert!(
        git_available(),
        "git is required for workspace integration tests"
    );

    let dir = tempdir().unwrap();
    let paths = test_paths(dir.path());
    paths.ensure_layout().unwrap();
    let remote = create_remote_repo(dir.path());
    clone_into_workspace(&remote, &paths, "owner/explicit");

    let config = Config::default();
    let ranked = ranked_value(issue("owner/explicit", 7), 80, 20);
    let outcome = prepare_value_issue_with_options(
        &paths,
        &config,
        ranked,
        PrepareOptions {
            explicit_prepare: true,
            gate_bypass_reason: None,
            recommendation_source: None,
        },
    )
    .await
    .unwrap();
    let workflow::PrepareOutcome::Prepared(item) = outcome else {
        panic!("expected prepared outcome");
    };

    let handoff = fs::read_to_string(item.handoff_json_path).unwrap();
    assert!(handoff.contains("\"value_assessment\""));
    assert!(handoff.contains("\"final_rank_score\""));
    assert!(handoff.contains("\"attention_score\""));
    assert!(handoff.contains("\"execution_score\""));
    assert!(handoff.contains("\"evidence_pack\""));
    assert!(handoff.contains("\"context_pack\""));
    assert!(handoff.contains("Explicit prepare bypassed low execution score 20"));
    let codex = fs::read_to_string(item.codex_md_path).unwrap();
    assert!(codex.contains("context/entry.md"));
    assert!(codex.contains("context/safety.md"));
}

#[tokio::test]
async fn prepare_writes_agent_safe_runtime_artifacts_without_running_scripts() {
    assert!(
        git_available(),
        "git is required for workspace integration tests"
    );

    let dir = tempdir().unwrap();
    let paths = test_paths(dir.path());
    paths.ensure_layout().unwrap();
    let remote = create_remote_repo_with_package_script(dir.path());
    clone_into_workspace(&remote, &paths, "owner/runtime");

    let config = Config::default();
    let ranked = ranked_value(issue("owner/runtime", 9), 82, 72);
    let outcome = prepare_value_issue_with_options(
        &paths,
        &config,
        ranked,
        PrepareOptions {
            explicit_prepare: true,
            gate_bypass_reason: None,
            recommendation_source: None,
        },
    )
    .await
    .unwrap();
    let workflow::PrepareOutcome::Prepared(item) = outcome else {
        panic!("expected prepared outcome");
    };

    assert!(PathBuf::from(&item.agent_policy_path).exists());
    assert!(PathBuf::from(&item.probe_json_path).exists());
    assert!(PathBuf::from(&item.prepare_events_path).exists());
    assert!(item.readiness_score > 0);
    assert!(!paths
        .workspace_path_for("owner/runtime")
        .join("script-ran")
        .exists());

    let handoff = serde_json::from_str::<serde_json::Value>(
        &fs::read_to_string(&item.handoff_json_path).unwrap(),
    )
    .unwrap();
    assert_eq!(handoff["agent_policy"]["kind"], "issue_finder_agent_policy");
    assert_eq!(handoff["probe_pack"]["kind"], "issue_finder_probe_pack");
    assert_eq!(
        handoff["readiness"]["kind"],
        "issue_finder_execution_readiness"
    );

    let probe = serde_json::from_str::<serde_json::Value>(
        &fs::read_to_string(&item.probe_json_path).unwrap(),
    )
    .unwrap();
    assert!(probe["facts"]["detected_scripts"]
        .as_array()
        .unwrap()
        .iter()
        .any(|script| script["name"] == "test"));
    assert!(probe["facts"]["validation_candidates"]
        .as_array()
        .unwrap()
        .iter()
        .all(|candidate| candidate["approval"] == "requires_user_approval"));

    let policy = serde_json::from_str::<serde_json::Value>(
        &fs::read_to_string(&item.agent_policy_path).unwrap(),
    )
    .unwrap();
    assert!(policy["commands"]["requires_user_approval"]
        .as_array()
        .unwrap()
        .iter()
        .any(|command| command["command"] == "npm test"));
    assert!(policy["commands"]["forbidden"]
        .as_array()
        .unwrap()
        .iter()
        .any(|command| command["pattern"] == "project-defined scripts"));

    let probe_context = fs::read_to_string(
        PathBuf::from(&item.handoff_md_path)
            .parent()
            .unwrap()
            .join("context/probe.md"),
    )
    .unwrap();
    assert!(probe_context.contains("Issue Finder did not run tests, lint, build, install"));

    let events = fs::read_to_string(&item.prepare_events_path).unwrap();
    assert!(events.contains("\"type\":\"prepare_started\""));
    assert!(events.contains("\"type\":\"workspace_prepared\""));
    assert!(events.contains("\"type\":\"probe_started\""));
    assert!(events.contains("\"type\":\"agent_policy_written\""));
    assert!(events.contains("\"type\":\"handoff_written\""));
}

#[tokio::test]
async fn prepare_preserves_llm_summary_enhancement() {
    assert!(
        git_available(),
        "git is required for workspace integration tests"
    );

    let (base_url, handle) = start_llm_server();
    let dir = tempdir().unwrap();
    let paths = test_paths(dir.path());
    paths.ensure_layout().unwrap();
    let remote = create_remote_repo(dir.path());
    clone_into_workspace(&remote, &paths, "owner/llm");

    let mut config = Config::default();
    config.llm.enabled = true;
    config.llm.base_url = base_url;
    config.llm.api_key = "test-key".to_string();
    let ranked = ranked_value(issue("owner/llm", 8), 80, 60);

    let outcome = prepare_value_issue_with_options(
        &paths,
        &config,
        ranked,
        PrepareOptions {
            explicit_prepare: true,
            gate_bypass_reason: None,
            recommendation_source: None,
        },
    )
    .await
    .unwrap();
    handle.join().unwrap();
    let workflow::PrepareOutcome::Prepared(item) = outcome else {
        panic!("expected prepared outcome");
    };

    let handoff = fs::read_to_string(item.handoff_json_path).unwrap();
    assert!(handoff.contains("\"llm_enhancement\""));
    assert!(handoff.contains("\"status\": \"success\""));
    let markdown = fs::read_to_string(item.handoff_md_path).unwrap();
    assert!(markdown.contains("## LLM Summary"));
    assert!(markdown.contains("Mock LLM summary"));
}

fn test_paths(root: &Path) -> IssueFinderPaths {
    IssueFinderPaths {
        home: root.join("issue-finder-home"),
        config: root.join("issue-finder-home/config.toml"),
        cache_dir: root.join("issue-finder-home/cache"),
        workspaces_dir: root.join("issue-finder-home/workspaces"),
        inbox_dir: root.join("issue-finder-home/inbox"),
        reports_dir: root.join("issue-finder-home/reports"),
    }
}

fn issue(repo_full_name: &str, number: u64) -> GitHubIssue {
    GitHubIssue {
        id: number,
        number,
        title: "Fix Rust CLI parser".to_string(),
        body: "Expected graceful behavior in src/lib.rs".to_string(),
        labels: vec!["good first issue".to_string()],
        url: format!("https://github.com/{repo_full_name}/issues/{number}"),
        repo_full_name: repo_full_name.to_string(),
        repo_name: repo_full_name.split('/').nth(1).unwrap().to_string(),
        repo_description: "Rust CLI".to_string(),
        repo_stars: 10,
        created_at: Utc::now().to_rfc3339(),
        updated_at: Utc::now().to_rfc3339(),
    }
}

fn ranked_value(
    issue: GitHubIssue,
    final_rank_score: i32,
    execution_score: i32,
) -> RankedValueIssue {
    let enriched_issue = EnrichedIssue::from_issue(&issue);
    let attention_score = final_rank_score;
    let recommendation_category = if attention_score >= 70 && execution_score >= 70 {
        RecommendationCategory::HighValueReady
    } else if attention_score >= 70 && execution_score >= 40 {
        RecommendationCategory::HighValueNeedsScoping
    } else {
        RecommendationCategory::NeedsTriage
    };
    let value_assessment = ValueAssessment {
        final_rank_score,
        category: recommendation_category,
        attention_score,
        execution_score,
        profile_fit_score: 40,
        risk_penalty: if recommendation_category == RecommendationCategory::NeedsTriage {
            50
        } else {
            5
        },
        recommendation_category,
        attention_band: if attention_score >= 70 {
            ScoreBand::High
        } else if attention_score >= 40 {
            ScoreBand::Medium
        } else {
            ScoreBand::Low
        },
        execution_band: if execution_score >= 70 {
            ScoreBand::High
        } else if execution_score >= 40 {
            ScoreBand::Medium
        } else {
            ScoreBand::Low
        },
        signals: Vec::new(),
        risk_tags: Vec::new(),
        missing_evidence: Vec::new(),
        explanation: vec!["test recommendation evidence".to_string()],
        ..ValueAssessment::default()
    };
    let recommendation = RecommendationAssessment::from_value_assessment(&value_assessment);
    RankedValueIssue {
        issue,
        score: final_rank_score,
        value_assessment,
        enriched_issue,
        explanation: vec!["test recommendation evidence".to_string()],
        recommendation,
    }
}

fn create_remote_repo(root: &Path) -> PathBuf {
    let source = root.join("source");
    let remote = root.join("remote.git");
    fs::create_dir_all(source.join("src")).unwrap();
    fs::write(
        source.join("Cargo.toml"),
        "[package]\nname = \"fixture\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
    )
    .unwrap();
    fs::write(
        source.join("src/lib.rs"),
        "pub fn parse() -> bool { true }\n",
    )
    .unwrap();

    run_git(root, &["init", "--bare", remote.to_str().unwrap()]);
    run_git(&source, &["init"]);
    run_git(&source, &["checkout", "-b", "main"]);
    run_git(&source, &["add", "."]);
    run_git(
        &source,
        &[
            "-c",
            "user.name=Issue Finder",
            "-c",
            "user.email=issue-finder@example.invalid",
            "commit",
            "-m",
            "initial",
        ],
    );
    run_git(
        &source,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    run_git(&source, &["push", "-u", "origin", "main"]);
    run_git(
        root,
        &[
            "--git-dir",
            remote.to_str().unwrap(),
            "symbolic-ref",
            "HEAD",
            "refs/heads/main",
        ],
    );

    remote
}

fn create_remote_repo_with_package_script(root: &Path) -> PathBuf {
    let source = root.join("source-runtime");
    let remote = root.join("remote-runtime.git");
    fs::create_dir_all(source.join("src")).unwrap();
    fs::write(
        source.join("Cargo.toml"),
        "[package]\nname = \"fixture\"\nversion = \"0.1.0\"\nedition = \"2021\"\n",
    )
    .unwrap();
    fs::write(
        source.join("package.json"),
        r#"{"scripts":{"test":"node -e \"require('fs').writeFileSync('script-ran','yes')\"","lint":"eslint ."}}
"#,
    )
    .unwrap();
    fs::write(source.join("AGENTS.md"), "# Agent instructions\n").unwrap();
    fs::write(
        source.join("src/lib.rs"),
        "pub fn parse() -> bool { true }\n",
    )
    .unwrap();

    run_git(root, &["init", "--bare", remote.to_str().unwrap()]);
    run_git(&source, &["init"]);
    run_git(&source, &["checkout", "-b", "main"]);
    run_git(&source, &["add", "."]);
    run_git(
        &source,
        &[
            "-c",
            "user.name=Issue Finder",
            "-c",
            "user.email=issue-finder@example.invalid",
            "commit",
            "-m",
            "initial",
        ],
    );
    run_git(
        &source,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    run_git(&source, &["push", "-u", "origin", "main"]);
    run_git(
        root,
        &[
            "--git-dir",
            remote.to_str().unwrap(),
            "symbolic-ref",
            "HEAD",
            "refs/heads/main",
        ],
    );

    remote
}

fn clone_into_workspace(remote: &Path, paths: &IssueFinderPaths, repo_full_name: &str) {
    let workspace = paths.workspace_path_for(repo_full_name);
    fs::create_dir_all(workspace.parent().unwrap()).unwrap();
    run_git(
        workspace.parent().unwrap(),
        &[
            "clone",
            remote.to_str().unwrap(),
            workspace.file_name().unwrap().to_str().unwrap(),
        ],
    );
}

fn start_llm_server() -> (String, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let base_url = format!("http://{}", listener.local_addr().unwrap());
    let handle = thread::spawn(move || {
        let started = Instant::now();
        let mut served = 0usize;
        while served < 2 && started.elapsed() < Duration::from_secs(5) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(2)))
                        .unwrap();
                    let mut buffer = [0u8; 4096];
                    let _ = stream.read(&mut buffer).unwrap_or(0);
                    let body = r#"{"choices":[{"message":{"content":"Mock LLM summary"}}]}"#;
                    let response = format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    stream.write_all(response.as_bytes()).unwrap();
                    served += 1;
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(10));
                }
                Err(_) => break,
            }
        }
    });
    (base_url, handle)
}

fn run_git(cwd: &Path, args: &[&str]) {
    let output = Command::new("git")
        .current_dir(cwd)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {} failed: {}",
        args.join(" "),
        String::from_utf8_lossy(&output.stderr)
    );
}

fn git_output(cwd: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .current_dir(cwd)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {} failed: {}",
        args.join(" "),
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_string()
}
