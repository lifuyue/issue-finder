use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;

use anyhow::{Context, Result};
use futures::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

use super::{codex_config_override_args, discover_codex_binary};

const QUEUE_CAPACITY: usize = 128;
const DEFAULT_RPC_TIMEOUT_SECONDS: u64 = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppServerTransportMode {
    DaemonSocket,
    Stdio,
}

#[derive(Debug, Clone)]
pub struct ServerRequest {
    pub id: Value,
    pub method: String,
    pub params: Value,
}

#[derive(Debug, Clone)]
pub enum AppServerEvent {
    Notification { method: String, params: Value },
    ServerRequest(ServerRequest),
    Lagged { skipped: usize },
    Disconnected { message: String },
}

enum ClientCommand {
    Request {
        method: String,
        params: Value,
        reply: oneshot::Sender<Result<Value>>,
    },
    Respond {
        id: Value,
        result: std::result::Result<Value, Value>,
        reply: oneshot::Sender<Result<()>>,
    },
    Shutdown {
        reply: oneshot::Sender<()>,
    },
}

pub struct AppServerClient {
    command_tx: mpsc::Sender<ClientCommand>,
    event_rx: mpsc::Receiver<AppServerEvent>,
    worker: tokio::task::JoinHandle<()>,
    pub mode: AppServerTransportMode,
}

#[derive(Debug, Clone)]
pub struct WorkerMcpConfig {
    pub run_id: String,
    pub issue_task_id: String,
    pub package_id: String,
    pub snapshot_id: String,
    pub workspace: String,
}

impl AppServerClient {
    pub async fn connect() -> Result<Self> {
        let mode = match std::env::var("ISSUE_FINDER_CODEX_TRANSPORT")
            .ok()
            .as_deref()
        {
            Some("stdio") => AppServerTransportMode::Stdio,
            Some("daemon") => AppServerTransportMode::DaemonSocket,
            Some(other) => anyhow::bail!("unsupported ISSUE_FINDER_CODEX_TRANSPORT {other}"),
            None if !codex_config_override_args().is_empty() => AppServerTransportMode::Stdio,
            None => AppServerTransportMode::DaemonSocket,
        };
        match mode {
            AppServerTransportMode::DaemonSocket => Self::connect_daemon().await,
            AppServerTransportMode::Stdio => Self::connect_stdio(&[]).await,
        }
    }

    pub async fn connect_worker(config: &WorkerMcpConfig) -> Result<Self> {
        let executable = std::env::current_exe()?.to_string_lossy().to_string();
        let arguments = vec![
            "mcp".to_string(),
            "--profile".to_string(),
            "worker".to_string(),
            "--run-id".to_string(),
            config.run_id.clone(),
            "--issue-task-id".to_string(),
            config.issue_task_id.clone(),
            "--package-id".to_string(),
            config.package_id.clone(),
            "--snapshot-id".to_string(),
            config.snapshot_id.clone(),
            "--workspace".to_string(),
            config.workspace.clone(),
        ];
        let overrides = vec![
            "-c".to_string(),
            format!(
                "mcp_servers.issue_finder.command={}",
                serde_json::to_string(&executable)?
            ),
            "-c".to_string(),
            format!(
                "mcp_servers.issue_finder.args={}",
                serde_json::to_string(&arguments)?
            ),
            "-c".to_string(),
            r#"mcp_servers.issue_finder.env_vars=["ISSUE_FINDER_HOME"]"#.to_string(),
        ];
        Self::connect_stdio(&overrides).await
    }

    async fn connect_daemon() -> Result<Self> {
        let binary = discover_codex_binary()?;
        let config_args = codex_config_override_args();
        let output = Command::new(&binary)
            .args(&config_args)
            .args(["app-server", "daemon", "start"])
            .output()
            .await
            .context("unable to start Codex app-server daemon")?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let stdout = String::from_utf8_lossy(&output.stdout);
            let detail = if stderr.trim().is_empty() {
                stdout.trim()
            } else {
                stderr.trim()
            };
            anyhow::bail!(
                "Codex app-server daemon start failed with {}: {detail}",
                output.status
            );
        }
        let socket = codex_control_socket_path();
        let stream = UnixStream::connect(&socket)
            .await
            .with_context(|| format!("unable to connect Codex socket {}", socket.display()))?;
        let request = "ws://localhost/rpc".into_client_request()?;
        let (socket, _) = tokio_tungstenite::client_async(request, stream).await?;
        let (mut sink, mut stream) = socket.split();
        let (command_tx, mut command_rx) = mpsc::channel(QUEUE_CAPACITY);
        let (event_tx, event_rx) = mpsc::channel(QUEUE_CAPACITY);
        let worker = tokio::spawn(async move {
            let mut next_id = 1_u64;
            let mut pending = HashMap::new();
            let mut skipped = 0_usize;
            if initialize_websocket(&mut sink, &mut stream).await.is_err() {
                let _ = event_tx
                    .send(AppServerEvent::Disconnected {
                        message: "initialize handshake failed".to_string(),
                    })
                    .await;
                return;
            }
            loop {
                tokio::select! {
                    command = command_rx.recv() => {
                        let Some(command) = command else { break };
                        match command {
                            ClientCommand::Request { method, params, reply } => {
                                let id = next_id;
                                next_id += 1;
                                pending.insert(id, reply);
                                if sink.send(Message::Text(json!({"id":id,"method":method,"params":params}).to_string().into())).await.is_err() { break; }
                            }
                            ClientCommand::Respond { id, result, reply } => {
                                let value = match result { Ok(result) => json!({"id":id,"result":result}), Err(error) => json!({"id":id,"error":error}) };
                                let sent = sink.send(Message::Text(value.to_string().into())).await.context("server response write failed");
                                let _ = reply.send(sent);
                            }
                            ClientCommand::Shutdown { reply } => { let _ = sink.close().await; let _ = reply.send(()); break; }
                        }
                    }
                    message = stream.next() => {
                        let Some(Ok(Message::Text(text))) = message else { break };
                        if !route_message(&event_tx, &mut pending, &mut skipped, &text).await { break; }
                    }
                }
            }
            for (_, reply) in pending {
                let _ = reply.send(Err(anyhow::anyhow!("app-server disconnected")));
            }
            let _ = event_tx
                .send(AppServerEvent::Disconnected {
                    message: "app-server disconnected".to_string(),
                })
                .await;
        });
        Ok(Self {
            command_tx,
            event_rx,
            worker,
            mode: AppServerTransportMode::DaemonSocket,
        })
    }

    async fn connect_stdio(extra_config_args: &[String]) -> Result<Self> {
        let binary = discover_codex_binary()?;
        let config_args = codex_config_override_args();
        let mut child = Command::new(binary)
            .args(&config_args)
            .args(extra_config_args)
            .args(["app-server", "--stdio"])
            .kill_on_drop(true)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let stdin = child.stdin.take().context("missing app-server stdin")?;
        let stdout = child.stdout.take().context("missing app-server stdout")?;
        spawn_stdio_worker(child, stdin, stdout).await
    }

    pub async fn request(&self, method: impl Into<String>, params: Value) -> Result<Value> {
        let method = method.into();
        let timeout = rpc_timeout();
        let (reply, rx) = oneshot::channel();
        tokio::time::timeout(
            timeout,
            self.command_tx.send(ClientCommand::Request {
                method: method.clone(),
                params,
                reply,
            }),
        )
        .await
        .with_context(|| format!("timed out queueing app-server {method}"))??;
        tokio::time::timeout(timeout, rx)
            .await
            .with_context(|| format!("timed out waiting for app-server {method}"))??
    }

    pub async fn respond(
        &self,
        id: Value,
        result: std::result::Result<Value, Value>,
    ) -> Result<()> {
        let (reply, rx) = oneshot::channel();
        let timeout = rpc_timeout();
        tokio::time::timeout(
            timeout,
            self.command_tx
                .send(ClientCommand::Respond { id, result, reply }),
        )
        .await
        .context("timed out queueing app-server response")??;
        tokio::time::timeout(timeout, rx)
            .await
            .context("timed out waiting for app-server response acknowledgement")??
    }

    pub async fn next_event(&mut self) -> Option<AppServerEvent> {
        self.event_rx.recv().await
    }

    pub async fn shutdown(self) {
        let (reply, rx) = oneshot::channel();
        drop(self.event_rx);
        let _ = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            if self
                .command_tx
                .send(ClientCommand::Shutdown { reply })
                .await
                .is_ok()
            {
                let _ = rx.await;
            }
        })
        .await;
        self.worker.abort();
        let _ = self.worker.await;
    }
}

fn rpc_timeout() -> std::time::Duration {
    let seconds = std::env::var("ISSUE_FINDER_CODEX_RPC_TIMEOUT_SECONDS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(DEFAULT_RPC_TIMEOUT_SECONDS);
    std::time::Duration::from_secs(seconds)
}

fn codex_control_socket_path() -> PathBuf {
    std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            dirs::home_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join(".codex")
        })
        .join("app-server-control/app-server-control.sock")
}

async fn initialize_websocket<S>(
    sink: &mut S,
    stream: &mut (impl StreamExt<Item = std::result::Result<Message, tokio_tungstenite::tungstenite::Error>>
              + Unpin),
) -> Result<()>
where
    S: SinkExt<Message, Error = tokio_tungstenite::tungstenite::Error> + Unpin,
{
    sink.send(Message::Text(initialize_request().to_string().into()))
        .await?;
    while let Some(message) = stream.next().await {
        let message = message?;
        if let Message::Text(text) = message {
            let value: Value = serde_json::from_str(&text)?;
            if value.get("id") == Some(&json!(0)) {
                break;
            }
        }
    }
    sink.send(Message::Text(
        json!({"method":"initialized","params":{}})
            .to_string()
            .into(),
    ))
    .await?;
    Ok(())
}

fn initialize_request() -> Value {
    json!({"id":0,"method":"initialize","params":{"clientInfo":{"name":"issue-finder","title":"Issue Finder","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":true}}})
}

async fn route_message(
    event_tx: &mpsc::Sender<AppServerEvent>,
    pending: &mut HashMap<u64, oneshot::Sender<Result<Value>>>,
    skipped: &mut usize,
    text: &str,
) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(text) else {
        return true;
    };
    // A server request may reuse a numeric ID from the opposite direction.
    if let Some(id) = value
        .get("id")
        .and_then(Value::as_u64)
        .filter(|_| value.get("method").is_none())
    {
        if let Some(reply) = pending.remove(&id) {
            let result = value
                .get("error")
                .map(|e| Err(anyhow::anyhow!("app-server error: {e}")))
                .unwrap_or_else(|| Ok(value.get("result").cloned().unwrap_or(Value::Null)));
            let _ = reply.send(result);
            return true;
        }
    }
    let event = if let (Some(id), Some(method)) =
        (value.get("id"), value.get("method").and_then(Value::as_str))
    {
        AppServerEvent::ServerRequest(ServerRequest {
            id: id.clone(),
            method: method.to_string(),
            params: value.get("params").cloned().unwrap_or(Value::Null),
        })
    } else if let Some(method) = value.get("method").and_then(Value::as_str) {
        AppServerEvent::Notification {
            method: method.to_string(),
            params: value.get("params").cloned().unwrap_or(Value::Null),
        }
    } else {
        return true;
    };
    let lossless = matches!(&event, AppServerEvent::ServerRequest(_))
        || matches!(&event, AppServerEvent::Notification { method, .. } if lossless_notification(method));
    if lossless {
        if *skipped > 0
            && event_tx
                .send(AppServerEvent::Lagged {
                    skipped: std::mem::take(skipped),
                })
                .await
                .is_err()
        {
            return false;
        }
        event_tx.send(event).await.is_ok()
    } else {
        match event_tx.try_send(event) {
            Ok(()) => true,
            Err(mpsc::error::TrySendError::Full(_)) => {
                *skipped = skipped.saturating_add(1);
                true
            }
            Err(mpsc::error::TrySendError::Closed(_)) => false,
        }
    }
}

pub(super) fn lossless_notification(method: &str) -> bool {
    matches!(
        method,
        "turn/started"
            | "turn/completed"
            | "turn/plan/updated"
            | "turn/diff/updated"
            | "thread/tokenUsage/updated"
            | "serverRequest/resolved"
            | "error"
            | "item/started"
            | "item/completed"
            | "item/agentMessage/delta"
            | "item/plan/delta"
            | "item/reasoning/textDelta"
            | "item/reasoning/summaryTextDelta"
            | "thread/settings/updated"
    )
}

async fn spawn_stdio_worker(
    mut child: Child,
    mut stdin: ChildStdin,
    stdout: ChildStdout,
) -> Result<AppServerClient> {
    stdin
        .write_all(format!("{}\n", initialize_request()).as_bytes())
        .await?;
    let mut lines = BufReader::new(stdout).lines();
    while let Some(line) = lines.next_line().await? {
        let value: Value = serde_json::from_str(&line)?;
        if value.get("id") == Some(&json!(0)) {
            break;
        }
    }
    stdin
        .write_all(b"{\"method\":\"initialized\",\"params\":{}}\n")
        .await?;
    let (command_tx, mut command_rx) = mpsc::channel(QUEUE_CAPACITY);
    let (event_tx, event_rx) = mpsc::channel(QUEUE_CAPACITY);
    let worker = tokio::spawn(async move {
        let mut next_id = 1_u64;
        let mut pending = HashMap::new();
        let mut skipped = 0_usize;
        loop {
            tokio::select! {
                command = command_rx.recv() => {
                    match command {
                        Some(ClientCommand::Request{method,params,reply}) => {
                            let id=next_id;
                            next_id+=1;
                            pending.insert(id,reply);
                            let message=json!({"id":id,"method":method,"params":params});
                            if stdin.write_all(format!("{message}\n").as_bytes()).await.is_err(){ break; }
                        }
                        Some(ClientCommand::Respond{id,result,reply}) => {
                            let value=match result {
                                Ok(v)=>json!({"id":id,"result":v}),
                                Err(e)=>json!({"id":id,"error":e}),
                            };
                            let result=stdin.write_all(format!("{value}\n").as_bytes()).await.context("server response write failed");
                            let _=reply.send(result);
                        }
                        Some(ClientCommand::Shutdown{reply})=>{
                            drop(stdin);
                            if tokio::time::timeout(std::time::Duration::from_secs(3),child.wait()).await.is_err(){
                                let _=child.kill().await;
                            }
                            let _=reply.send(());
                            break;
                        }
                        None=>break,
                    }
                }
                line=lines.next_line()=>{
                    let Ok(Some(line))=line else {break};
                    if !route_message(&event_tx,&mut pending,&mut skipped,&line).await {break;}
                }
            }
        }
    });
    Ok(AppServerClient {
        command_tx,
        event_rx,
        worker,
        mode: AppServerTransportMode::Stdio,
    })
}

#[cfg(test)]
mod delivery_tests {
    use super::*;

    #[tokio::test]
    async fn a_full_queue_preserves_lifecycle_and_does_not_swallow_a_server_question() {
        let (tx, mut rx) = mpsc::channel(1);
        let (ask, reply) = oneshot::channel();
        let mut pending = HashMap::from([(7, ask)]);
        let mut skipped = 0;
        let chunk = r#"{"method":"item/commandExecution/outputDelta","params":{"delta":"a"}}"#;
        for _ in 0..3 {
            assert!(route_message(&tx, &mut pending, &mut skipped, chunk).await);
        }
        let delivery = async {
            for msg in [
                r#"{"id":7,"method":"item/tool/requestUserInput","params":{}}"#,
                r#"{"id":7,"result":{"ok":true}}"#,
                r#"{"method":"turn/completed","params":{}}"#,
            ] {
                assert!(route_message(&tx, &mut pending, &mut skipped, msg).await);
            }
        };
        let drain = async {
            assert!(matches!(
                rx.recv().await,
                Some(AppServerEvent::Notification { .. })
            ));
            assert!(matches!(
                rx.recv().await,
                Some(AppServerEvent::Lagged { skipped: 2 })
            ));
            assert!(matches!(rx.recv().await,Some(AppServerEvent::ServerRequest(r)) if r.id==7));
            assert!(
                matches!(rx.recv().await,Some(AppServerEvent::Notification{method,..}) if method=="turn/completed")
            );
        };
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            tokio::join!(delivery, drain);
        })
        .await
        .unwrap();
        assert_eq!(reply.await.unwrap().unwrap(), json!({"ok":true}));
    }
}
