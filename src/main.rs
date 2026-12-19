use anyhow::{Context, Result};
use clap::Parser;
use issue_finder::cli::{
    Cli, Command, FeedbackCommand, InboxCommand, McpProfile, MemoryDreamsCommand,
    MemoryHintsCommand, ProfileCommand, ToolsCommand, ToolsProfile,
};
use issue_finder::config::{initialize_interactive, Config};
use issue_finder::dispatch::{handle_agents_cli, handle_dispatch_cli};
use issue_finder::doctor;
use issue_finder::inbox::{self, InboxStatus};
use issue_finder::memory::{
    memory_dream, memory_dream_show, memory_dreams_list, memory_events, memory_hint_update,
    memory_hints_list, memory_recall, memory_status, memory_suppress_scope, memory_tombstone,
    parse_query_kind, render_memory_dream_detail, render_memory_dreams, render_memory_events,
    render_memory_hint, render_memory_hints, render_memory_recall, render_memory_status,
    render_memory_tombstone, run_offline_eval as run_memory_offline_eval, MemoryHintStatus,
};
use issue_finder::paths::IssueFinderPaths;
use issue_finder::profile_bootstrap::{bootstrap_profile, render_profile_bootstrap_report};
use issue_finder::recommendation::{
    record_event_for_key, DiscoveryScope, IssueKey, RecommendationEventSource,
    RecommendationEventType, RepositoryScope, ScoutOptions,
};
use issue_finder::tool_runtime::{
    default_call_id, IssueFinderToolOutput, IssueFinderToolRuntime, WorkerCapability,
};
use issue_finder::tool_specs::{list_tool_specs_for_profile, ToolProfile};
use issue_finder::workflow;

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("warn")),
        )
        .init();

    let cli = Cli::parse();
    let paths = IssueFinderPaths::resolve()?;

    match cli.command {
        Command::DecisionConfigure(args) => {
            let result = issue_finder::config::configure_decision(
                &paths,
                args.provider.into(),
                args.concurrency,
                args.candidate_budget,
                args.timeout_seconds,
            );
            match result {
                Ok(result) => println!("{}", serde_json::to_string(&result)?),
                Err(error) => {
                    println!(
                        "{}",
                        serde_json::json!({"success":false,"error":error.to_string()})
                    );
                    std::process::exit(1);
                }
            }
        }
        Command::DecisionAuthInit { replace } => {
            match issue_finder::decision::codex_auth::initialize(&paths, replace) {
                Ok(result) => println!("{}", serde_json::to_string(&result)?),
                Err(error) => {
                    println!(
                        "{}",
                        serde_json::json!({"success":false,"error":error.to_string()})
                    );
                    std::process::exit(1);
                }
            }
        }
        Command::DecisionCheck {
            provider,
            codex_binary,
        } => {
            let result: Result<serde_json::Value> = async {
                let mut config = Config::load_or_default(&paths)?;
                if let Some(provider) = provider {
                    config.decision.provider = provider.into();
                }
                if let Some(binary) = codex_binary {
                    anyhow::ensure!(
                        provider.is_none()
                            || config.decision.provider
                                == issue_finder::config::DecisionProvider::Codex,
                        "--codex-binary cannot be combined with a non-Codex --provider"
                    );
                    config.decision.provider = issue_finder::config::DecisionProvider::Codex;
                    config.decision.codex_binary = binary;
                }
                config.decision.validate()?;
                issue_finder::decision::probe(&config.decision).await
            }
            .await;
            match result {
                Ok(result) => println!("{}", serde_json::to_string(&result)?),
                Err(error) => {
                    println!(
                        "{}",
                        serde_json::json!({"success":false,"error":error.to_string()})
                    );
                    std::process::exit(1);
                }
            }
        }
        Command::Init(args) => {
            let config = initialize_interactive(&paths, args.force)?;
            println!("Issue Finder initialized at {}", paths.home.display());
            if config.github.token.trim().is_empty() {
                println!(
                    "GitHub token is empty; `scout`, `prepare`, and `daily` may hit API limits."
                );
            }
        }
        Command::Scout(args) => {
            let config = Config::load(&paths)?;
            let scope = discovery_scope(args.repo)?;
            let result =
                issue_finder::recommendation::RecommendationEngine::for_codex(&paths, &config)
                    .scout(
                        args.limit,
                        args.refresh,
                        ScoutOptions {
                            include_filtered: false,
                            record_exposure: !args.dry_run,
                            source: RecommendationEventSource::CliScout,
                        },
                        scope,
                    )
                    .await?;
            if args.stats_json {
                println!("{}", serde_json::to_string_pretty(&result)?);
            } else if args.json {
                println!("{}", serde_json::to_string_pretty(&result.ranked)?);
            } else {
                println!("{}", workflow::render_ranked(&result.ranked));
            }
        }
        Command::Assess(args) => {
            let config = Config::load(&paths)?;
            let reference = workflow::IssueSelector::new(args.issue, args.url).issue_ref()?;
            let issue = issue_finder::github::GitHubClient::new(&config)?
                .fetch_issue_for_assessment(&reference)
                .await?;
            let ranked =
                issue_finder::recommendation::RecommendationEngine::for_codex(&paths, &config)
                    .assess_issue(
                        issue,
                        args.refresh,
                        !args.dry_run,
                        RecommendationEventSource::CliAssess,
                    )
                    .await?;
            if args.json {
                println!("{}", serde_json::to_string_pretty(&ranked)?);
            } else {
                println!("{}", workflow::render_ranked(&[ranked]));
            }
        }
        Command::Prepare(args) => {
            let config = Config::load(&paths)?;
            let outcome =
                workflow::prepare_from_input(&paths, &config, args.issue, args.url).await?;
            println!("{}", workflow::render_prepare_outcome(&outcome));
        }
        Command::Handoff(args) => {
            let use_json = args.json && !args.print;
            let contents = workflow::read_handoff(&paths, &args.inbox_id, use_json)?;
            println!("{contents}");
        }
        Command::Inbox(args) => match args.command {
            Some(InboxCommand::Archive { inbox_id }) => {
                let index = inbox::update_status(&paths, &inbox_id, InboxStatus::Archived)?;
                if let Some(item) = index.items.iter().find(|item| item.id == inbox_id) {
                    let _ = record_event_for_key(
                        &paths,
                        IssueKey::new(item.repo_full_name.clone(), item.issue_number),
                        RecommendationEventType::Dismissed,
                        RecommendationEventSource::InboxArchive,
                    );
                }
                println!("{}", inbox::render_index(&index));
            }
            Some(InboxCommand::Done { inbox_id }) => {
                let index = inbox::update_status(&paths, &inbox_id, InboxStatus::Done)?;
                if let Some(item) = index.items.iter().find(|item| item.id == inbox_id) {
                    let _ = record_event_for_key(
                        &paths,
                        IssueKey::new(item.repo_full_name.clone(), item.issue_number),
                        RecommendationEventType::Done,
                        RecommendationEventSource::InboxDone,
                    );
                }
                println!("{}", inbox::render_index(&index));
            }
            None => {
                let index = inbox::load_index(&paths)?;
                if args.json {
                    println!("{}", serde_json::to_string_pretty(&index)?);
                } else {
                    println!("{}", inbox::render_index(&index));
                }
            }
        },
        Command::Feedback(args) => match args.command {
            FeedbackCommand::Read { issue } => {
                println!(
                    "{}",
                    workflow::record_feedback(&paths, &issue, RecommendationEventType::Read)?
                );
            }
            FeedbackCommand::Dismiss { issue } => {
                println!(
                    "{}",
                    workflow::record_feedback(&paths, &issue, RecommendationEventType::Dismissed)?
                );
            }
            FeedbackCommand::Restore { issue } => {
                println!(
                    "{}",
                    workflow::record_feedback(&paths, &issue, RecommendationEventType::Restored)?
                );
            }
            FeedbackCommand::Show { issue } => {
                println!("{}", workflow::render_feedback_state(&paths, &issue)?);
            }
        },
        Command::Daily(args) => {
            let config = Config::load(&paths)?;
            let scope = discovery_scope(args.repo)?;
            let (report, path) =
                workflow::daily(&paths, &config, args.top, args.refresh, scope).await?;
            println!("{}", workflow::render_daily(&report, &path));
        }
        Command::Report(args) => {
            println!("{}", workflow::read_report(&paths, args.date)?);
        }
        Command::Profile(args) => match args.command {
            ProfileCommand::Bootstrap(args) => {
                let scan_root = match args.scan_root {
                    Some(path) => path,
                    None => dirs::home_dir()
                        .ok_or_else(|| anyhow::anyhow!("unable to determine home directory"))?,
                };
                let report = bootstrap_profile(&scan_root)?;
                if args.json {
                    println!("{}", serde_json::to_string(&report)?);
                } else {
                    println!("{}", render_profile_bootstrap_report(&report));
                }
            }
        },
        Command::Agents(args) => {
            println!("{}", handle_agents_cli(&paths, args)?);
        }
        Command::Dispatch(args) => {
            let dispatch_paths = paths.clone();
            let output =
                tokio::task::spawn_blocking(move || handle_dispatch_cli(&dispatch_paths, *args))
                    .await??;
            println!("{output}");
        }
        Command::Eval(args) => match args.command {
            issue_finder::cli::EvalCommand::Contract(contract_args) => {
                let contract = issue_finder::eval_contract::current_eval_contract();
                if contract_args.json {
                    println!("{}", serde_json::to_string_pretty(&contract)?);
                } else {
                    println!(
                        "Issue Finder eval contract v{} (runtime: {})",
                        contract.version, contract.default_runtime
                    );
                }
            }
            issue_finder::cli::EvalCommand::Recommendation(eval_args) => {
                if !eval_args.offline && !eval_args.live {
                    anyhow::bail!("choose either --offline or --live");
                }
                if eval_args.offline {
                    let report = if let Some(dataset) = eval_args.dataset.as_deref() {
                        issue_finder::recommendation::eval::run_external_dataset_eval(
                            dataset,
                            &eval_args.output,
                        )?
                    } else {
                        issue_finder::recommendation::eval::run_offline_eval(&eval_args.output)?
                    };
                    println!(
                        "Wrote offline recommendation eval to {} ({} samples).",
                        eval_args.output.display(),
                        report.overall.samples
                    );
                } else {
                    let config = Config::load(&paths)?;
                    let report = issue_finder::recommendation::eval::run_live_eval(
                        &config,
                        eval_args.limit,
                        eval_args.refresh,
                        &eval_args.output,
                    )
                    .await?;
                    println!(
                        "Wrote live recommendation eval to {} ({} visible candidates).",
                        eval_args.output.display(),
                        report.summary.total_visible
                    );
                }
            }
            issue_finder::cli::EvalCommand::AgentLoop(eval_args) => {
                if !eval_args.offline {
                    anyhow::bail!("agent loop eval currently requires --offline");
                }
                let report = issue_finder::agent_loop_eval::run_offline_eval(&eval_args.output)?;
                println!(
                    "Wrote offline agent loop eval to {} ({} samples).",
                    eval_args.output.display(),
                    report.metrics.total_samples
                );
            }
            issue_finder::cli::EvalCommand::CodexRuntime(eval_args) => {
                let marker = eval_args.marker.unwrap_or_else(|| {
                    format!("IF-NATIVE-EVAL-{}", chrono::Utc::now().timestamp_millis())
                });
                let report = issue_finder::codex_runtime_eval::run_codex_runtime_eval(
                    &eval_args.workspace.to_string_lossy(),
                    eval_args.timeout_seconds,
                    marker,
                )
                .await;
                println!("{}", serde_json::to_string_pretty(&report)?);
            }
            issue_finder::cli::EvalCommand::RecoveryPrepare(eval_args) => {
                let scenario = issue_finder::recovery_eval::prepare_recovery_eval(
                    paths,
                    &eval_args.scenario,
                    &eval_args.workspace.to_string_lossy(),
                    eval_args.marker,
                )?;
                println!("{}", serde_json::to_string_pretty(&scenario)?);
            }
        },
        Command::Memory(args) => match args.command {
            issue_finder::cli::MemoryCommand::Status => {
                let output = memory_status(&paths)?;
                if args.json {
                    println!("{}", serde_json::to_string_pretty(&output)?);
                } else {
                    println!("{}", render_memory_status(&output));
                }
            }
            issue_finder::cli::MemoryCommand::Events(events_args) => {
                let output = memory_events(&paths, events_args.issue)?;
                if args.json {
                    println!("{}", serde_json::to_string_pretty(&output)?);
                } else {
                    println!("{}", render_memory_events(&output));
                }
            }
            issue_finder::cli::MemoryCommand::Recall(recall_args) => {
                let output = memory_recall(
                    &paths,
                    &recall_args.issue,
                    parse_query_kind(&recall_args.kind)?,
                    recall_args.limit,
                )?;
                if args.json {
                    println!("{}", serde_json::to_string_pretty(&output)?);
                } else {
                    println!("{}", render_memory_recall(&output));
                }
            }
            issue_finder::cli::MemoryCommand::Dreams(dreams_args) => match dreams_args.command {
                MemoryDreamsCommand::List => {
                    let output = memory_dreams_list(&paths)?;
                    if args.json {
                        println!("{}", serde_json::to_string_pretty(&output)?);
                    } else {
                        println!("{}", render_memory_dreams(&output));
                    }
                }
                MemoryDreamsCommand::Show { dream_id } => {
                    let output = memory_dream_show(&paths, &dream_id)?;
                    if args.json {
                        println!("{}", serde_json::to_string_pretty(&output)?);
                    } else {
                        println!("{}", render_memory_dream_detail(&output));
                    }
                }
            },
            issue_finder::cli::MemoryCommand::Hints(hints_args) => match hints_args.command {
                MemoryHintsCommand::List => {
                    let output = memory_hints_list(&paths)?;
                    if args.json {
                        println!("{}", serde_json::to_string_pretty(&output)?);
                    } else {
                        println!("{}", render_memory_hints(&output));
                    }
                }
                MemoryHintsCommand::Approve { hint_id } => {
                    let output =
                        memory_hint_update(&paths, &hint_id, MemoryHintStatus::Approved, None)?;
                    if args.json {
                        println!("{}", serde_json::to_string_pretty(&output)?);
                    } else {
                        println!("{}", render_memory_hint(&output));
                    }
                }
                MemoryHintsCommand::Reject { hint_id } => {
                    let output =
                        memory_hint_update(&paths, &hint_id, MemoryHintStatus::Rejected, None)?;
                    if args.json {
                        println!("{}", serde_json::to_string_pretty(&output)?);
                    } else {
                        println!("{}", render_memory_hint(&output));
                    }
                }
                MemoryHintsCommand::Pin { hint_id } => {
                    let output =
                        memory_hint_update(&paths, &hint_id, MemoryHintStatus::Pinned, None)?;
                    if args.json {
                        println!("{}", serde_json::to_string_pretty(&output)?);
                    } else {
                        println!("{}", render_memory_hint(&output));
                    }
                }
                MemoryHintsCommand::Deprioritize { hint_id } => {
                    let output = memory_hint_update(
                        &paths,
                        &hint_id,
                        MemoryHintStatus::Deprioritized,
                        None,
                    )?;
                    if args.json {
                        println!("{}", serde_json::to_string_pretty(&output)?);
                    } else {
                        println!("{}", render_memory_hint(&output));
                    }
                }
            },
            issue_finder::cli::MemoryCommand::Suppress(suppress_args) => {
                let output = memory_suppress_scope(&paths, &suppress_args.scope)?;
                if args.json {
                    println!("{}", serde_json::to_string_pretty(&output)?);
                } else {
                    println!("{}", render_memory_hint(&output));
                }
            }
            issue_finder::cli::MemoryCommand::Tombstone { id } => {
                let output = memory_tombstone(&paths, &id)?;
                if args.json {
                    println!("{}", serde_json::to_string_pretty(&output)?);
                } else {
                    println!("{}", render_memory_tombstone(&output));
                }
            }
            issue_finder::cli::MemoryCommand::Dream(dream_args) => {
                let output = memory_dream(&paths, &dream_args.scope)?;
                if args.json {
                    println!("{}", serde_json::to_string_pretty(&output)?);
                } else {
                    println!(
                        "Dream run {}: {} dreams, {} hints.",
                        output.run_id,
                        output.dreams.len(),
                        output.hints.len()
                    );
                }
            }
            issue_finder::cli::MemoryCommand::Eval(eval_args) => {
                if !eval_args.offline {
                    anyhow::bail!("memory eval currently requires --offline");
                }
                let report = run_memory_offline_eval(&eval_args.output)?;
                println!(
                    "Wrote offline memory eval to {} ({} samples).",
                    eval_args.output.display(),
                    report.metrics.total_samples
                );
            }
        },
        Command::Tools(args) => {
            let profile = match args.profile {
                ToolsProfile::Session => ToolProfile::Session,
                ToolsProfile::Control => ToolProfile::Control,
            };
            let runtime = |config| match profile {
                ToolProfile::Session => IssueFinderToolRuntime::session(paths.clone(), config),
                _ => IssueFinderToolRuntime::new(paths.clone(), config),
            };
            match args.command {
                ToolsCommand::List => {
                    println!(
                        "{}",
                        serde_json::to_string(&list_tool_specs_for_profile(profile))?
                    );
                }
                ToolsCommand::Call(args) => {
                    let call_id = args.call_id.unwrap_or_else(default_call_id);
                    let invocation = issue_finder::tool_adapters::json::parse_invocation(
                        args.tool.clone(),
                        &args.arguments,
                        call_id.clone(),
                        args.turn_id.clone(),
                    );
                    let output = match invocation {
                        Ok(invocation) => match Config::load_or_default(&paths) {
                            Ok(config) => runtime(config).execute(invocation).await,
                            Err(error)
                                if profile == ToolProfile::Session
                                    || args.tool == "issue-finder.status" =>
                            {
                                runtime(Config::default())
                                    .with_config_load_error(error.to_string())
                                    .execute(invocation)
                                    .await
                            }
                            Err(error) => IssueFinderToolOutput::failure(
                                call_id,
                                args.turn_id,
                                args.tool,
                                "system_error",
                                error.to_string(),
                            ),
                        },
                        Err(error) => IssueFinderToolOutput::failure(
                            call_id,
                            args.turn_id,
                            args.tool,
                            "invalid_arguments",
                            error,
                        ),
                    };
                    println!("{}", serde_json::to_string(&output)?);
                    if profile == ToolProfile::Session && !output.success {
                        std::process::exit(1);
                    }
                }
            }
        }
        Command::Mcp(args) => {
            let (config, config_load_error) = match Config::load_or_default(&paths) {
                Ok(config) => (config, None),
                Err(error) => (Config::default(), Some(error.to_string())),
            };
            let (runtime, profile) = match args.profile {
                McpProfile::Session => (
                    IssueFinderToolRuntime::session(paths.clone(), config),
                    ToolProfile::Session,
                ),
                McpProfile::Panel => {
                    if let Some(error) = config_load_error {
                        anyhow::bail!(error);
                    }
                    return issue_finder::ui::serve(paths, config).await;
                }
                McpProfile::Control => (
                    IssueFinderToolRuntime::new(paths.clone(), config),
                    ToolProfile::Control,
                ),
                McpProfile::Worker => {
                    let capability = WorkerCapability {
                        run_id: args.run_id.context("worker MCP requires --run-id")?,
                        issue_task_id: args
                            .issue_task_id
                            .context("worker MCP requires --issue-task-id")?,
                        package_id: args
                            .package_id
                            .context("worker MCP requires --package-id")?,
                        snapshot_id: args
                            .snapshot_id
                            .context("worker MCP requires --snapshot-id")?,
                        workspace: args.workspace.context("worker MCP requires --workspace")?,
                    };
                    (
                        IssueFinderToolRuntime::worker(paths.clone(), config, capability),
                        ToolProfile::Worker,
                    )
                }
            };
            let runtime = if let Some(error) = config_load_error {
                if profile == ToolProfile::Session {
                    runtime.with_config_load_error(error)
                } else {
                    anyhow::bail!(error);
                }
            } else {
                runtime
            };
            issue_finder::tool_adapters::mcp::serve_stdio(runtime, profile).await?;
        }
        Command::Supervise(args) => {
            issue_finder::dispatch::RunSupervisor::new(paths.clone())
                .run(&args.run_id)
                .await?;
        }
        Command::Doctor => {
            doctor::ensure_paths(&paths)?;
            let config = Config::load_or_default(&paths)?;
            let checks = doctor::run_doctor(&paths, Some(&config)).await;
            println!("{}", doctor::render_doctor(&checks));
        }
    }

    Ok(())
}

fn discovery_scope(repo: Option<String>) -> Result<DiscoveryScope> {
    match repo {
        Some(repo) => Ok(DiscoveryScope::repository(RepositoryScope::parse(&repo)?)),
        None => Ok(DiscoveryScope::Global),
    }
}
