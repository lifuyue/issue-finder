//! Projection of public Codex items. Thread IDs alone aren't sufficient: a
//! previously used thread can contain unrelated turns, including other runs.
use anyhow::Result;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use std::collections::HashMap;

use super::{
    model::{timestamp, Flow, Node},
    redact::{clean, fields, private_source, text},
};
use crate::{dispatch::DispatchRun, paths::IssueFinderPaths};

const PAGE: usize = 192;

pub(super) fn sync(paths: &IssueFinderPaths, run: &DispatchRun, f: &mut Flow) -> Result<()> {
    let Some(thread) = run.selected_thread_id.as_deref() else {
        return Ok(());
    };
    let conn =
        Connection::open_with_flags(paths.dispatch_db_path(), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let prefix = format!("issue-finder:{}:attempt:", run.id);
    let mut turns = HashMap::new();
    let mut stmt=conn.prepare("SELECT turn_id, client_message_id FROM codex_outbox
        WHERE thread_id=?1 AND method='turn/start' AND turn_id IS NOT NULL AND status='sent' AND client_message_id IS NOT NULL")?;
    for row in stmt.query_map([thread], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })? {
        let (turn, id) = row?;
        if let Some(attempt) = id.strip_prefix(&prefix).and_then(|n| n.parse::<u32>().ok()) {
            turns.insert(turn, attempt);
        }
    }
    if let Some(id) = &run.current_turn_id {
        turns.insert(id.clone(), run.attempt_count);
    }
    if turns.is_empty() {
        return Ok(());
    }
    let mut events = conn.prepare(
        "SELECT sequence,method,payload_json,created_at FROM codex_runtime_events
        WHERE thread_id=?1 AND sequence>?2 AND created_at>=?3 ORDER BY sequence LIMIT ?4",
    )?;
    let rows = events.query_map(
        params![
            thread,
            f.runtime_sequence,
            run.started_at.as_ref().unwrap_or(&run.created_at),
            PAGE + 1
        ],
        |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        },
    )?;
    f.catching_up = false;
    for (idx, row) in rows.enumerate() {
        if idx == PAGE {
            f.catching_up = true;
            break;
        }
        let (seq, method, raw, created) = row?;
        let mut data: Value = serde_json::from_str(&raw)?;
        f.runtime_sequence = seq;
        let at = timestamp(&created);
        if matches!(
            method.as_str(),
            "runtime/lagged" | "runtime/disconnected" | "runtime/reconnected"
        ) {
            if run.completed_at.as_ref().is_some_and(|end| &created > end) {
                continue;
            }
            f.reconcile = true;
            let (label, status) = match method.as_str() {
                "runtime/lagged" => ("部分增量日志缺失，已核对持久化记录", "partial"),
                "runtime/disconnected" => ("Worker 连接中断", "failed"),
                _ => ("Worker 已重连", "completed"),
            };
            f.upsert(Node::new(
                &format!("connection-{seq}"),
                "connection",
                label,
                status,
                at,
                fields(&data, &["skipped", "message"]),
            ));
            f.emit(json!({"type":"CUSTOM","name":method,"value":{"skipped":data["skipped"]}}));
            f.checkpoint(at);
            continue;
        }
        let Some(turn) = data
            .get("turnId")
            .or_else(|| data.pointer("/turn/id"))
            .and_then(Value::as_str)
            .map(str::to_owned)
        else {
            continue;
        };
        let Some(&attempt) = turns.get(&turn) else {
            continue;
        };
        if method == "item/completed" {
            if let Some(item) = data["item"]["id"].as_str() {
                f.fragments.remove(&format!("{turn}-{item}"));
            }
        }
        // A raw patch stream can mix private and public paths. Only render
        // changes from per-file records and the filtered turn diff.
        if method == "item/fileChange/outputDelta" {
            continue;
        }
        if matches!(
            method.as_str(),
            "item/agentMessage/delta" | "item/plan/delta" | "item/commandExecution/outputDelta"
        ) {
            let Some(delta) = complete_lines(&conn, f, &turn, seq, &data)? else {
                continue;
            };
            data["delta"] = json!(delta);
        }
        if project(f, &method, &data, &turn, attempt, at, seq) {
            f.checkpoint(at);
        }
    }
    // A reconciled thread/read can have items not present in the event queue.
    // Only use these once the corresponding event window has been consumed.
    if !f.catching_up
        && (f.reconcile || f.meta().finalizing || f.last_status != run.status.as_str())
    {
        f.reconcile = false;
        let mut turns: Vec<_> = turns.into_iter().collect();
        turns.sort_by_key(|(_, attempt)| *attempt);
        for (turn, attempt) in turns {
            let mut stmt = conn.prepare(
                "SELECT payload_json,updated_at FROM codex_items
                WHERE thread_id=?1 AND turn_id=?2 ORDER BY created_at,id",
            )?;
            for row in stmt.query_map(params![thread, turn], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })? {
                let (raw, updated) = row?;
                let item: Value = serde_json::from_str(&raw)?;
                let Some(id) = item["id"].as_str() else {
                    continue;
                };
                let key = format!("item-{turn}-{id}");
                let status = item["status"].as_str().unwrap_or("");
                if f.node(&key).is_some_and(|n| n.status != "running") {
                    continue;
                }
                if !matches!(
                    status,
                    "completed" | "failed" | "declined" | "interrupted" | "cancelled"
                ) && f.node(&key).is_some()
                {
                    continue;
                }
                let at = timestamp(&updated);
                if render_item(f, &turn, attempt, &item, at, None) {
                    f.checkpoint(at);
                }
            }
            // thread/read may also be the only source for a turn's end.
            let key = format!("turn-{turn}");
            if f.node(&key).is_some_and(|n| n.status != "running") {
                continue;
            }
            let saved = conn
                .query_row(
                    "SELECT payload_json, updated_at FROM codex_turns WHERE thread_id=?1 AND id=?2
                 AND status IN ('completed','failed','interrupted','canceled','cancelled')",
                    params![thread, turn],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?;
            if let Some((raw, updated)) = saved {
                let at = timestamp(&updated);
                let record: Value = serde_json::from_str(&raw)?;
                if project(
                    f,
                    "turn/completed",
                    &json!({"turn":record}),
                    &turn,
                    attempt,
                    at,
                    0,
                ) {
                    if let Some(n) = f.view.nodes.iter_mut().find(|n| n.id == key) {
                        n.data["recovered"] = json!(true);
                    }
                    f.checkpoint(at);
                }
            }
        }
    }
    Ok(())
}

// A credential can straddle notifications or even pages. Keep just the first
// unconsumed sequence in the journal, never the unredacted partial string.
fn complete_lines(
    conn: &Connection,
    f: &mut Flow,
    turn: &str,
    seq: i64,
    p: &Value,
) -> Result<Option<String>> {
    let (Some(item), Some(delta)) = (p["itemId"].as_str(), p["delta"].as_str()) else {
        return Ok(None);
    };
    let key = format!("{turn}-{item}");
    let first = *f.fragments.entry(key.clone()).or_insert(seq);
    if first < 0 || !delta.contains('\n') {
        return Ok(None);
    }
    let mut line = String::new();
    if first < seq {
        let mut stmt = conn.prepare(
            "SELECT json_extract(payload_json,'$.delta') FROM codex_runtime_events
            WHERE sequence>=?1 AND sequence<?2 AND thread_id=?3 AND turn_id=?4
            AND json_extract(payload_json,'$.itemId')=?5 ORDER BY sequence",
        )?;
        for part in stmt.query_map(params![first, seq, f.meta().thread_id, turn, item], |r| {
            r.get::<_, Option<String>>(0)
        })? {
            if let Some(chunk) = part? {
                line.push_str(chunk.rsplit('\n').next().unwrap_or(""));
            }
            if line.len() > 65_536 {
                f.fragments.insert(key, -1);
                return Ok(None);
            }
        }
    }
    line.push_str(&delta[..=delta.rfind('\n').unwrap()]);
    if line.contains("-----BEGIN") {
        f.fragments.insert(key, -1);
        return Ok(None);
    }
    if delta.ends_with('\n') {
        f.fragments.remove(&key);
    } else {
        f.fragments.insert(key, seq);
    }
    Ok(Some(line))
}

fn turn_node(f: &mut Flow, turn: &str, attempt: u32, at: i64) -> String {
    let id = format!("turn-{turn}");
    if f.node(&id).is_none() {
        let title = if attempt > 1 {
            format!("重试 · 第 {attempt} 次尝试")
        } else {
            "实现变更".to_string()
        };
        f.upsert(Node::new(
            &id,
            "turn",
            &title,
            "running",
            at,
            json!({"turnId":turn,"attempt":attempt}),
        ));
        f.emit(json!({"type":"STEP_STARTED","stepName":id}));
    }
    id
}

pub(super) fn project(
    f: &mut Flow,
    method: &str,
    p: &Value,
    turn: &str,
    attempt: u32,
    at: i64,
    seq: i64,
) -> bool {
    match method {
        "turn/started" | "turn/completed" => {
            let exists = f.node(&format!("turn-{turn}")).is_some();
            let key = turn_node(f, turn, attempt, at);
            if method == "turn/started" {
                return !exists;
            } else {
                let mut n = f.node(&key).unwrap().clone();
                if n.status != "running" {
                    return false;
                }
                n.status = match p["turn"]["status"].as_str() {
                    Some("completed") => "completed",
                    Some("interrupted" | "cancelled" | "canceled") => "cancelled",
                    _ => "failed",
                }
                .into();
                n.end = Some(at);
                n.data["status"] = p["turn"]["status"].clone();
                if let Some(error) = p.pointer("/turn/error/message").and_then(Value::as_str) {
                    n.data["error"] = json!(text(error));
                }
                f.upsert(n);
                f.emit(json!({"type":"STEP_FINISHED","stepName":key}));
            }
            true
        }
        "item/started" | "item/completed" => render_item(
            f,
            turn,
            attempt,
            &p["item"],
            at,
            Some(method == "item/completed"),
        ),
        "item/agentMessage/delta" | "item/plan/delta" | "item/commandExecution/outputDelta" => {
            let (Some(item), Some(delta)) = (p["itemId"].as_str(), p["delta"].as_str()) else {
                return false;
            };
            let id = format!("item-{turn}-{item}");
            let Some(mut node) = f.node(&id).cloned() else {
                return false;
            };
            if node.data["suppressed"] == true {
                return false;
            }
            if !matches!(node.kind.as_str(), "message" | "plan" | "command")
                || node.status != "running"
            {
                return false;
            }
            let previous = node.data["log"].as_str().unwrap_or_default();
            if previous.ends_with("[truncated]") {
                return false;
            }
            let log = text(&format!("{previous}{delta}"));
            if node.kind == "message"
                && !delta.is_empty()
                && log.starts_with(previous)
                && log.len() > previous.len()
            {
                f.emit(json!({"type":"TEXT_MESSAGE_CONTENT","messageId":id,"delta":&log[previous.len()..]}));
            }
            node.data["log"] = json!(log);
            f.upsert(node);
            false
        }
        "turn/plan/updated" | "turn/diff/updated" | "error" => {
            let parent = turn_node(f, turn, attempt, at);
            let (kind, label, status, data) = match method {
                "turn/plan/updated" => (
                    "plan",
                    "执行计划",
                    "completed",
                    fields(p, &["plan", "explanation"]),
                ),
                "turn/diff/updated" => ("diff", "文件差异", "completed", safe_diff(p)),
                _ => (
                    "error",
                    "执行异常",
                    if p["willRetry"] == true {
                        "retrying"
                    } else {
                        "failed"
                    },
                    json!({"error":p.pointer("/error/message").and_then(Value::as_str),"willRetry":p["willRetry"]}),
                ),
            };
            let id = if kind == "error" {
                format!("error-{seq}")
            } else {
                format!("{kind}-{turn}")
            };
            f.upsert(Node::new(&id, kind, label, status, at, data).under(&parent));
            f.emit(json!({"type":"CUSTOM","name":method,"value":{"nodeId":id}}));
            true
        }
        "thread/tokenUsage/updated" => {
            if let Some(n) = p
                .pointer("/tokenUsage/total/totalTokens")
                .and_then(Value::as_u64)
            {
                f.meta_mut().tokens = Some(n);
            }
            false
        }
        _ => false,
    }
}

// An allowlist is intentional. Reasoning, encrypted items, user prompts, file
// blobs, server environment and private MCP metadata never reach the widget.
fn render_item(
    f: &mut Flow,
    turn: &str,
    attempt: u32,
    item: &Value,
    at: i64,
    finished: Option<bool>,
) -> bool {
    let Some(item_id) = item["id"].as_str() else {
        return false;
    };
    let native = item["type"].as_str().unwrap_or("");
    let (kind, label, mut data) = match native {
        "agentMessage" => ("message", "Codex".into(), fields(item, &["text", "phase"])),
        "plan" => ("plan", "执行计划".into(), fields(item, &["text"])),
        "commandExecution" => {
            let command = item["command"].as_str().unwrap_or_default();
            if command.is_empty() || private_source(command) {
                let mut summary = fields(item, &["exitCode", "durationMs"]);
                summary["suppressed"] = json!(true);
                ("command", "已隐藏敏感命令与输出".into(), summary)
            } else {
                (
                    "command",
                    command.to_owned(),
                    fields(
                        item,
                        &[
                            "command",
                            "cwd",
                            "aggregatedOutput",
                            "exitCode",
                            "durationMs",
                        ],
                    ),
                )
            }
        }
        "fileChange" => (
            "files",
            "文件变更".into(),
            json!({"changes":item["changes"].as_array().into_iter().flatten().map(safe_diff).collect::<Vec<_>>()}),
        ),
        "mcpToolCall" => (
            "tool",
            format!(
                "{} · {}",
                item["server"].as_str().unwrap_or("MCP"),
                item["tool"].as_str().unwrap_or("tool")
            ),
            json!({"server":item["server"],"tool":item["tool"],"durationMs":item["durationMs"],
                "section":if item["server"]=="issue_finder" && item["tool"]=="read_context" {item.pointer("/arguments/section")}else{None},
                "result":item.pointer("/result/content").and_then(Value::as_array).into_iter().flatten()
                .filter_map(|v|v["text"].as_str()).take(4).collect::<Vec<_>>(),"error":item.pointer("/error/message")}),
        ),
        "webSearch" => ("search", "搜索".into(), fields(item, &["query"])),
        "dynamicToolCall" => (
            "tool",
            item["tool"].as_str().unwrap_or("工具调用").to_string(),
            fields(item, &["tool", "status", "durationMs"]),
        ),
        _ => return false,
    };
    let key = format!("item-{turn}-{item_id}");
    let previous = f.node(&key).cloned();
    if previous
        .as_ref()
        .is_some_and(|n| n.status != "running" && n.status != "partial")
    {
        return false;
    }
    let parent = turn_node(f, turn, attempt, at);
    let status = match (finished, item["status"].as_str()) {
        (_, Some("failed" | "declined")) => "failed",
        (_, Some("interrupted" | "cancelled")) => "cancelled",
        (_, _) if item["exitCode"].as_i64().is_some_and(|n| n != 0) => "failed",
        (Some(false), _) | (None, Some("inProgress" | "running")) => "running",
        (None, None) => "partial",
        _ => "completed",
    };
    data["itemId"] = json!(item_id);
    data["turnId"] = json!(turn);
    if finished.is_none() {
        data["recovered"] = json!(true);
    }
    let start = previous.as_ref().map_or(at, |n| n.at);
    if let Some(log) = previous.as_ref().and_then(|n| n.data["log"].as_str()) {
        if data["aggregatedOutput"].as_str().unwrap_or("").is_empty()
            && data["text"].as_str().unwrap_or("").is_empty()
        {
            data["log"] = json!(log);
        }
    }
    let mut n = Node::new(&key, kind, &label, status, start, data).under(&parent);
    if status != "running" && previous.is_some() {
        n.end = Some(at);
    }
    // A persisted item can supply either edge after a missed notification.
    // Match the span to the state transition, independent of the source.
    if status == "running" && previous.is_none() {
        if kind == "message" {
            f.emit(json!({"type":"TEXT_MESSAGE_START","role":"assistant","messageId":key}));
        } else if matches!(kind, "tool" | "command" | "files" | "search") {
            f.emit(json!({"type":"TOOL_CALL_START","toolCallId":key,"toolCallName":native}));
            let args = clean(fields(
                &n.data,
                &["server", "tool", "command", "cwd", "query"],
            ));
            f.emit(json!({"type":"TOOL_CALL_ARGS","toolCallId":key,"delta":args.to_string()}));
        }
    } else if status != "running" && previous.as_ref().is_some_and(|n| n.status == "running") {
        if kind == "message" {
            if let Some(full) = n.data["text"].as_str() {
                let prev = previous
                    .as_ref()
                    .and_then(|n| n.data["log"].as_str())
                    .unwrap_or("");
                if let Some(tail) = full.strip_prefix(prev).filter(|s| !s.is_empty()) {
                    f.emit(json!({"type":"TEXT_MESSAGE_CONTENT","messageId":key,"delta":tail}));
                }
            }
            f.emit(json!({"type":"TEXT_MESSAGE_END","messageId":key}));
        } else if matches!(kind, "tool" | "command" | "files" | "search") {
            f.emit(json!({"type":"TOOL_CALL_END","toolCallId":key}));
            f.emit(json!({"type":"TOOL_CALL_RESULT","toolCallId":key,"messageId":format!("result-{key}"),"role":"tool","content":json!({"status":status,"nodeId":key}).to_string()}));
        }
    }
    f.upsert(n);
    true
}

fn safe_diff(item: &Value) -> Value {
    let private = item["path"].as_str().is_some_and(private_source)
        || item["diff"].as_str().is_some_and(|s| {
            s.lines().any(|line| {
                ["diff --git ", "+++ ", "--- "]
                    .iter()
                    .any(|prefix| line.starts_with(prefix))
                    && private_source(line)
            })
        });
    if private {
        json!({"diff":"[redacted]","suppressed":true})
    } else {
        fields(item, &["path", "diff", "kind"])
    }
}

// Old runs and disconnected clients can lack a final turn acknowledgement.
// End only the display spans. Do not invent an exit code or command success.
pub(super) fn end_incomplete(f: &mut Flow) {
    let open: Vec<_> = f
        .view
        .nodes
        .iter()
        .filter(|n| n.status == "running")
        .cloned()
        .collect();
    for mut node in open.into_iter().rev() {
        node.status = "partial".into();
        node.data["incomplete"] = json!(true);
        match node.kind.as_str() {
            "turn" => f.emit(json!({"type":"STEP_FINISHED","stepName":node.id})),
            "message" => f.emit(json!({"type":"TEXT_MESSAGE_END","messageId":node.id})),
            "tool" | "command" | "search" | "files" => {
                f.emit(json!({"type":"TOOL_CALL_END","toolCallId":node.id}))
            }
            _ => {}
        }
        f.upsert(node);
    }
}
