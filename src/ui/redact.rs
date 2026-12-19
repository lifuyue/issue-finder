//! Apply a second filter after selecting the small subset of business fields
//! a widget is allowed to see. Never store raw runtime envelopes in the panel.
use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

const TEXT_LIMIT: usize = 16_384;

static SECRET: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?ix)
      \b(?:sk-(?:proj-|svcacct-)?|github_pat_|gh[pousr]_|glpat-|xox[baprs]-)[\w-]{8,}
      |(?:bearer|basic)\s+[\w./+=-]+
      |(?:https?|ssh|git)://[^\s/@]*:[^\s/@]*@
      |-----BEGIN[^\n]*PRIVATE\x20KEY-----(?s:.*?)(?:-----END[^\n]*PRIVATE\x20KEY-----|\z)
      |(?m:^[\x20\t+-]*(?:export[\x20\t]+)?(?-i:[A-Z_][A-Z0-9_]{1,})=[^\n]*)
      |(?m:[^\n]*(?:authorization|cookie|password|passwd|secret|token|api[_-]?key|private[_-]?key)["']?\s*[:=][^\n]*)
      |(?m:[^\n]*(?:--(?:password|token|api-key)|-H\s+["']?Authorization)\s+[^\n]*)
      |[A-Za-z0-9_-]{14,}\.[A-Za-z0-9_-]{14,}\.[A-Za-z0-9_-]{14,}
    "#).expect("credential patterns")
});

// A printenv or .env read can return an arbitrary value with no key or
// recognizable token prefix. Suppress the entire output, including deltas.
static PRIVATE_SOURCE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?ix)
       (?:^|[\x20\t\n/'"(|;&])(?:printenv|env|set|export|declare|typeset)(?:[\x20\t\n'")|;&]|\z)
       |\b(?:os\.environ|process\.env|std::env::vars|system\.getenv)\b
       |(?:^|[\x20\t\n/'"])(?:\.env(?:[.\w-]*)|\.netrc|\.npmrc|\.pypirc|id_rsa|id_ed25519)(?:[\x20\t\n'"]|\z)
    "#).expect("sensitive source patterns")
});

pub(super) fn private_source(value: &str) -> bool {
    PRIVATE_SOURCE.is_match(value)
}

pub(super) fn text(value: &str) -> String {
    let scrubbed = SECRET.replace_all(value, "[redacted]");
    let mut s: String = scrubbed.chars().take(TEXT_LIMIT).collect();
    if s.len() < scrubbed.len() {
        s.push_str("\n… [truncated]");
    }
    s
}

pub(super) fn clean(mut value: Value) -> Value {
    filter(&mut value, 0);
    value
}

fn filter(v: &mut Value, depth: usize) {
    if depth > 14 {
        *v = Value::String("[truncated]".into());
        return;
    }
    match v {
        Value::Object(map) => {
            map.retain(|key, _| {
                let name = key.to_ascii_lowercase().replace(['_', '-'], "");
                !matches!(
                    name.as_str(),
                    "env"
                        | "environment"
                        | "environmentvariables"
                        | "headers"
                        | "authorization"
                        | "cookie"
                        | "password"
                        | "credentials"
                        | "secret"
                        | "reasoning"
                        | "encryptedcontent"
                        | "sessioncontext"
                        | "accesstoken"
                        | "refreshtoken"
                        | "token"
                        | "apikey"
                        | "privatekey"
                ) && ![
                    "apikey",
                    "password",
                    "secret",
                    "token",
                    "privatekey",
                    "cookie",
                ]
                .iter()
                .any(|suffix| name.ends_with(suffix))
            });
            for item in map.values_mut() {
                filter(item, depth + 1);
            }
        }
        Value::Array(arr) => {
            arr.truncate(150);
            for item in arr {
                filter(item, depth + 1);
            }
        }
        Value::String(s) => *s = text(s),
        _ => {}
    }
}

pub(super) fn fields(value: &Value, keys: &[&str]) -> Value {
    Value::Object(
        keys.iter()
            .filter_map(|&key| value.get(key).map(|v| (key.to_owned(), v.clone())))
            .collect(),
    )
}
