use std::collections::BTreeMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::redact;

pub(super) fn now() -> i64 {
    Utc::now().timestamp_millis()
}

pub(super) fn timestamp(raw: &str) -> i64 {
    DateTime::parse_from_rfc3339(raw)
        .map(|d| d.timestamp_millis())
        .unwrap_or_default()
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Meta {
    pub id: String,
    pub title: String,
    pub issue: String,
    pub mode: String,
    pub phase: String,
    pub created: i64,
    pub updated: i64,
    pub busy: bool,
    #[serde(default)]
    pub finalizing: bool,
    pub workspace: String,
    pub run_id: String,
    pub thread_id: String,
    pub turn_id: String,
    pub attempt: u32,
    pub tokens: Option<u64>,
    pub pending: Vec<Value>,
    pub feedback: BTreeMap<String, String>,
    pub github: Value,
    pub outcome: Value,
    pub version: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Node {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    pub kind: String,
    pub label: String,
    pub status: String,
    pub at: i64,
    pub end: Option<i64>,
    pub data: Value,
}

impl Node {
    pub fn new(id: &str, kind: &str, label: &str, status: &str, at: i64, data: Value) -> Self {
        Self {
            id: id.to_owned(),
            parent_id: None,
            kind: kind.to_owned(),
            label: redact::text(label),
            status: status.to_owned(),
            at,
            end: None,
            data: redact::clean(data),
        }
    }
    pub fn under(mut self, parent: &str) -> Self {
        self.parent_id = Some(parent.to_owned());
        self
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(super) struct View {
    pub meta: Meta,
    pub nodes: Vec<Node>,
}

// Private routing information stays in the local journal, outside MCP messages.
#[derive(Default, Serialize, Deserialize)]
pub(super) struct Flow {
    pub view: View,
    pub cursor: i64,
    pub owner: Option<u32>,
    pub active_node: String,
    pub profile: Value,
    pub search: Value,
    #[serde(default)]
    pub decision_provider: Option<crate::config::DecisionProvider>,
    pub inbox_id: String,
    pub review_id: String,
    pub package_id: String,
    pub task_id: String,
    pub interaction_id: String,
    pub runtime_sequence: i64,
    pub protocol_run: Option<String>,
    pub prior_run: Option<String>,
    pub interrupt: Option<String>,
    pub last_status: String,
    pub catching_up: bool,
    #[serde(default)]
    pub fragments: BTreeMap<String, i64>,
    #[serde(default)]
    pub reconcile: bool,
    #[serde(skip)]
    pub events: Vec<Value>,
    #[serde(skip)]
    pub previous: Option<View>,
    #[serde(skip)]
    pub batches: Vec<Value>,
}

impl Flow {
    pub fn new(id: &str) -> Self {
        let mut f = Self::default();
        f.view.meta = Meta {
            id: id.to_owned(),
            title: "Issue Finder".into(),
            mode: "session".into(),
            phase: "idle".into(),
            created: now(),
            updated: now(),
            ..Meta::default()
        };
        f
    }

    pub fn meta(&self) -> &Meta {
        &self.view.meta
    }
    pub fn meta_mut(&mut self) -> &mut Meta {
        &mut self.view.meta
    }
    pub fn node(&self, id: &str) -> Option<&Node> {
        self.view.nodes.iter().find(|n| n.id == id)
    }
    pub fn upsert(&mut self, node: Node) {
        if let Some(n) = self.view.nodes.iter_mut().find(|n| n.id == node.id) {
            *n = node;
        } else {
            self.view.nodes.push(node);
        }
    }
    pub fn emit(&mut self, mut ev: Value) {
        // submit_result can request input before the native turn emits its
        // final message. Late acknowledgements need a child protocol run.
        if self.protocol_run.is_none()
            && !matches!(ev["type"].as_str(), Some("RUN_FINISHED" | "RUN_ERROR"))
        {
            self.start();
        }
        ev["timestamp"] = json!(now());
        self.events.push(ev);
    }

    // An AG-UI run is a protocol segment. A dispatch can span many segments.
    pub fn start(&mut self) {
        if self.protocol_run.is_some() {
            return;
        }
        let run = format!(
            "{}:{}:{}",
            self.meta().id,
            self.cursor + 1,
            self.events.len()
        );
        let mut event = json!({"type":"RUN_STARTED","threadId":self.meta().id,"runId":run});
        if let Some(parent) = self.prior_run.take() {
            event["parentRunId"] = json!(parent);
        }
        self.interrupt = None;
        self.protocol_run = Some(run);
        self.emit(event);
    }

    pub fn close(&mut self, input: Option<(&str, &str)>) {
        let Some(run) = self.protocol_run.take() else {
            return;
        };
        if input.is_none()
            && matches!(
                self.meta().phase.as_str(),
                "failed" | "disconnected" | "unconfirmed"
            )
        {
            let message = self.meta().outcome["detail"]
                .as_str()
                .unwrap_or("未收到有效的最终验收记录");
            self.emit(json!({"type":"RUN_ERROR","message":message,"code":self.meta().phase}));
            self.prior_run = Some(run);
            return;
        }
        let outcome = if let Some((id, reason)) = input {
            self.interrupt = Some(id.into());
            json!({"type":"interrupt","interrupts":[{"id":id,"reason":reason,"payload":{"phase":self.meta().phase}}]})
        } else if self.meta().phase == "cancelled" {
            json!({"type":"cancelled"})
        } else {
            json!({"type":"success"})
        };
        self.emit(
            json!({"type":"RUN_FINISHED","threadId":self.meta().id,"runId":run,
            "outcome":outcome,"result":{"phase":self.meta().phase}}),
        );
        self.prior_run = Some(run);
    }

    pub fn begin_action(&mut self, kind: &str, label: &str, data: Value) {
        self.start();
        let id = format!("step-{}", self.cursor + 1);
        self.emit(json!({"type":"STEP_STARTED","stepName":id}));
        self.upsert(Node::new(&id, kind, label, "running", now(), data));
        self.active_node = id;
        self.owner = Some(std::process::id());
        self.meta_mut().busy = true;
        self.meta_mut().version += 1;
    }
    pub fn finish_action(&mut self, status: &str, data: Value) {
        let id = std::mem::take(&mut self.active_node);
        if let Some(node) = self.view.nodes.iter_mut().find(|n| n.id == id) {
            node.status = status.to_owned();
            node.end = Some(now());
            node.data["output"] = redact::clean(data);
        }
        self.emit(json!({"type":"STEP_FINISHED","stepName":id}));
        self.owner = None;
        self.meta_mut().busy = false;
        self.meta_mut().version += 1;
    }
    pub fn fail(&mut self, why: &str) {
        let message = redact::text(why);
        self.finish_action("failed", json!({"error":message}));
        if self.meta().run_id.is_empty() && self.protocol_run.is_some() {
            self.emit(json!({"type":"RUN_ERROR","message":message}));
            self.prior_run = self.protocol_run.take();
        } else if !self.meta().run_id.is_empty() && !self.live() {
            self.close(None);
        }
    }
    pub fn live(&self) -> bool {
        matches!(
            self.meta().phase.as_str(),
            "starting" | "running" | "evaluating" | "needs_user" | "reconnecting"
        )
    }

    pub fn checkpoint(&mut self, at: i64) {
        if let Some(previous) = self.previous.take() {
            if let Some(mut batch) = self.frame(&previous) {
                batch["at"] = json!(at);
                self.batches.push(batch);
            }
            self.previous = Some(self.view.clone());
        }
    }

    // State operations are append/replace only. Consumers can resume at any
    // frame boundary without applying a partially received patch.
    pub fn frame(&mut self, before: &View) -> Option<Value> {
        let mut delta = vec![];
        for (i, node) in self.view.nodes.iter().enumerate() {
            match before.nodes.get(i) {
                Some(old) if old == node => {}
                Some(_) => {
                    delta.push(json!({"op":"replace","path":format!("/nodes/{i}"),"value":node}))
                }
                None => delta.push(json!({"op":"add","path":"/nodes/-","value":node})),
            }
        }
        if self.cursor > 0
            && before.meta == self.view.meta
            && delta.is_empty()
            && self.events.is_empty()
        {
            return None;
        }
        // An external approval or a recovered record can be state-only.
        if self.events.is_empty() && self.protocol_run.is_none() {
            let interrupted = self.interrupt.clone();
            self.start();
            if let Some(id) = interrupted {
                self.close(Some((&id, "user_input")));
            } else if !self.live() {
                self.close(None);
            }
        }
        self.cursor += 1;
        self.meta_mut().updated = now();
        let change = if self.cursor == 1 {
            json!({"type":"STATE_SNAPSHOT","snapshot":self.view,"timestamp":now()})
        } else {
            delta.push(json!({"op":"replace","path":"/meta","value":self.meta()}));
            json!({"type":"STATE_DELTA","delta":delta,"timestamp":now()})
        };
        let mut events = std::mem::take(&mut self.events);
        let position = if events.last().is_some_and(|event| {
            matches!(event["type"].as_str(), Some("RUN_FINISHED" | "RUN_ERROR"))
        }) {
            events.len() - 1
        } else {
            events.len()
        };
        events.insert(position, change);
        Some(json!({"cursor":self.cursor,"at":self.meta().updated,"events":events}))
    }
}
