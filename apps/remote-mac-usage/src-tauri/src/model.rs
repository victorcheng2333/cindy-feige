use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::time::{SystemTime, UNIX_EPOCH};

pub const CODEX_DEFAULT_LIMIT_BUCKET: &str = "__default__";
pub const STALE_BUCKET_GRACE_MS: f64 = 24.0 * 60.0 * 60.0 * 1000.0;
const UNSAFE_BUCKET_KEYS: &[&str] = &["__proto__", "constructor", "prototype"];
const GENERIC_BUCKET_KEYS_BY_PRIORITY: &[&str] = &["codex", CODEX_DEFAULT_LIMIT_BUCKET];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Quota {
    pub minutes: Option<i64>,
    pub remaining: f64,
    pub resets_at: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ServiceKind {
    Claude,
    ChatGPT,
    Antigravity,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub provider_id: String,
    pub name: String,
    pub service: ServiceKind,
    pub plan: String,
    pub windows: Vec<Quota>,
    pub updated_at: Option<f64>,
    pub failed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub device_id: String,
    pub name: String,
    pub online: bool,
    pub remote_control_enabled: bool,
    pub platform: String,
    pub accounts: Vec<Account>,
    pub providers: Vec<ProviderEntry>,
    pub error: Option<String>,
    pub checked_at: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProviderEntry {
    pub id: String,
    pub name: String,
    pub service: ServiceKind,
    pub accounts: Vec<String>,
}

impl ProviderEntry {
    pub fn of(base: &Account) -> Self {
        Self { id: base.provider_id.clone(), name: base.name.clone(), service: base.service, accounts: Vec::new() }
    }

    pub fn account_label(&self, account: &Account) -> Option<String> {
        let prefix = format!("{} · ", self.name);
        let who = account.name.strip_prefix(&prefix).filter(|who| !who.trim().is_empty())
            .or_else(|| (account.name != self.name).then_some(account.name.as_str()));
        let plan = Some(account.plan.trim()).filter(|plan| !plan.is_empty());
        let identity = account.identity.as_deref().map(str::trim).filter(|id| !id.is_empty() && Some(*id) != who);
        let parts: Vec<&str> = [who, identity, plan].into_iter().flatten().collect();
        (!parts.is_empty()).then(|| parts.join(" · "))
    }
}

pub fn attach_account_labels(entries: &mut [ProviderEntry], accounts: &[Account], previous: &[ProviderEntry]) {
    for entry in entries.iter_mut() {
        let mut labels: Vec<String> = Vec::new();
        let mut read_any = false;
        for account in accounts.iter().filter(|a| a.provider_id == entry.id) {
            read_any = true;
            if let Some(label) = entry.account_label(account) {
                if !labels.contains(&label) {
                    labels.push(label);
                }
            }
        }
        entry.accounts = if read_any {
            labels
        } else {
            previous.iter().find(|p| p.id == entry.id).map(|p| p.accounts.clone()).unwrap_or_default()
        };
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoginChoice {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LoginView {
    Idle,
    Browser,
    Connections { choices: Vec<LoginChoice> },
    Accounts { choices: Vec<LoginChoice> },
    Verification { target: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub signed_in: bool,
    pub busy: bool,
    pub error: Option<String>,
    pub login: LoginView,
    pub devices: Vec<Device>,
    pub updated_at: Option<f64>,
    pub demo: bool,
    pub selected_device_ids: Vec<String>,
    pub device_order: Vec<String>,
    pub disabled_providers: Vec<String>,
}

impl Snapshot {
    pub fn initial() -> Self {
        Self {
            signed_in: false,
            busy: false,
            error: None,
            login: LoginView::Idle,
            devices: Vec::new(),
            updated_at: None,
            demo: false,
            selected_device_ids: Vec::new(),
            device_order: Vec::new(),
            disabled_providers: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    State,
    Refresh,
    Cancel,
    Logout,
    Hide,
    Quit,
    Sso { org: String },
    Connection { id: String },
    Account { id: String },
    SendCode { identifier: String },
    VerifyCode { identifier: String, code: String },
    SsoSendCode,
    SsoVerify { code: String },
    SelectDevices { device_ids: Vec<String> },
    ReorderDevices { device_ids: Vec<String> },
    SetProviderEnabled { provider_id: String, enabled: bool },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IntRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

pub fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

fn finite_number(value: Option<&Value>) -> Option<f64> {
    value.and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn bounded_text(value: Option<&Value>, fallback: &str) -> String {
    match value.and_then(Value::as_str) {
        Some(s) => s.chars().take(200).collect(),
        None => fallback.to_string(),
    }
}

fn positive_timestamp(value: Option<&Value>) -> Option<f64> {
    finite_number(value).filter(|&n| n > 0.0)
}

pub fn parse_devices(raw: &Value, self_id: &str) -> Result<Vec<Device>, String> {
    let list = raw
        .as_object()
        .and_then(|o| o.get("devices"))
        .and_then(Value::as_array)
        .ok_or_else(|| "电脑列表格式不正确".to_string())?;

    let mut out = Vec::new();
    for item in list {
        let Some(d) = item.as_object() else { continue };
        let Some(device_id) = d.get("deviceId").and_then(Value::as_str) else {
            continue;
        };
        let platform_raw = d.get("platform").and_then(Value::as_str).unwrap_or("");
        if device_id == self_id
            || device_id.starts_with("quota-cat-")
            || matches!(platform_raw, "ios" | "android")
        {
            continue;
        }
        let online = d.get("online").and_then(Value::as_bool) == Some(true);
        let remote_control_enabled = d.get("remoteControlEnabled").and_then(Value::as_bool)
            == Some(true)
            && d.get("controlEnabled").and_then(Value::as_bool) != Some(false);
        out.push(Device {
            device_id: device_id.to_string(),
            name: bounded_text(d.get("name"), "未命名电脑"),
            platform: bounded_text(d.get("platform"), ""),
            online,
            remote_control_enabled,
            accounts: Vec::new(),
            providers: Vec::new(),
            error: None,
            checked_at: None,
        });
    }
    Ok(out)
}

pub fn subscription_providers(raw: &Value) -> Result<Vec<Map<String, Value>>, String> {
    let providers = raw
        .as_object()
        .and_then(|o| o.get("providers"))
        .and_then(Value::as_array)
        .ok_or_else(|| "电脑未返回账号列表".to_string())?;

    let mut out = Vec::new();
    for value in providers {
        let Some(p) = value.as_object() else { continue };
        let connected = p.get("connected").and_then(Value::as_bool) == Some(true);
        let removed = p.get("removed").and_then(Value::as_bool).unwrap_or(false);
        let suspended = p.get("suspended").and_then(Value::as_bool).unwrap_or(false);
        let alias = p.get("subscriptionPoolAlias").and_then(Value::as_bool).unwrap_or(false);
        let Some(id) = p.get("id").and_then(Value::as_str) else {
            continue;
        };
        let auth = p.get("auth").and_then(Value::as_object);
        let is_oauth = auth.and_then(|a| a.get("method")).and_then(Value::as_str) == Some("oauth");
        let access_ok = match p.get("access") {
            None | Some(Value::Null) => true,
            Some(v) => {
                v.as_object()
                    .and_then(|a| a.get("kind"))
                    .and_then(Value::as_str)
                    == Some("subscription")
            }
        };
        let native = auth
            .and_then(|a| a.get("native"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let pool_kind = p
            .get("subscriptionAccountPool")
            .or_else(|| p.get("subscriptionPool"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let supported = matches!(native, "claude" | "codex")
            || matches!(id, "anthropic" | "openai")
            || matches!(pool_kind, "anthropic" | "openai");
        if connected && !removed && !suspended && !alias && is_oauth && access_ok && supported {
            out.push(p.clone());
        }
    }
    Ok(out)
}

pub fn empty_account(p: &Map<String, Value>) -> Account {
    let native = p
        .get("auth")
        .and_then(Value::as_object)
        .and_then(|a| a.get("native"))
        .and_then(Value::as_str);
    let id = p
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if id == "antigravity" {
        return Account {
            provider_id: id.clone(),
            id,
            name: "Agy".to_string(),
            service: ServiceKind::Antigravity,
            plan: String::new(),
            windows: Vec::new(),
            updated_at: None,
            failed: false,
            error: None,
            identity: None,
        };
    }
    let pool_kind = p
        .get("subscriptionAccountPool")
        .or_else(|| p.get("subscriptionPool"))
        .and_then(Value::as_str);
    let openai = native == Some("codex") || id == "openai" || pool_kind == Some("openai");
    Account {
        provider_id: id.clone(),
        id,
        name: bounded_text(p.get("name"), if openai { "ChatGPT" } else { "Claude" }),
        service: if openai {
            ServiceKind::ChatGPT
        } else {
            ServiceKind::Claude
        },
        plan: String::new(),
        windows: Vec::new(),
        updated_at: None,
        failed: false,
        error: None,
        identity: None,
    }
}

pub fn is_codex_bucket_stale(bucket: &Map<String, Value>, current_ms: f64) -> bool {
    let mut windows = Vec::new();
    for key in ["primary", "secondary"] {
        if let Some(w) = bucket.get(key).and_then(Value::as_object) {
            windows.push(w);
        }
    }
    if windows.is_empty() {
        return false;
    }
    let mut max_reset: Option<f64> = None;
    for w in &windows {
        let Some(r) = positive_timestamp(w.get("resetsAt")) else {
            return false;
        };
        max_reset = Some(max_reset.map_or(r, |prev| prev.max(r)));
    }
    match max_reset {
        Some(r) => r * 1000.0 + STALE_BUCKET_GRACE_MS < current_ms,
        None => false,
    }
}

fn read_bucket_table(value: Option<&Value>) -> Option<Vec<(String, Map<String, Value>)>> {
    let obj = value?.as_object()?;
    let mut out = Vec::new();
    for (k, v) in obj {
        if UNSAFE_BUCKET_KEYS.contains(&k.as_str()) {
            continue;
        }
        if let Some(entry) = v.as_object() {
            out.push((k.clone(), entry.clone()));
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn normalize_model_token(value: Option<&str>) -> String {
    value
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

pub fn select_codex_usage_for_model(
    fallback: Option<&Value>,
    by_limit_id: Option<&Value>,
    app_server_buckets: Option<&Value>,
    model_id: Option<&str>,
    current_ms: f64,
) -> Option<Map<String, Value>> {
    let table = read_bucket_table(by_limit_id).or_else(|| read_bucket_table(app_server_buckets));
    let Some(buckets) = table else {
        return fallback.and_then(Value::as_object).cloned();
    };
    let live: Vec<(String, Map<String, Value>)> = buckets
        .into_iter()
        .filter(|(_, b)| !is_codex_bucket_stale(b, current_ms))
        .collect();
    if live.is_empty() {
        return None;
    }
    let model = normalize_model_token(model_id);
    if !model.is_empty() {
        let mut longest: Option<(usize, Map<String, Value>)> = None;
        for (_, b) in &live {
            let name = normalize_model_token(b.get("limitName").and_then(Value::as_str));
            if name.is_empty() {
                continue;
            }
            if name == model {
                return Some(b.clone());
            }
            if model.contains(&name)
                && longest.as_ref().map_or(true, |(len, _)| name.len() > *len)
            {
                longest = Some((name.len(), b.clone()));
            }
        }
        if let Some((_, matched)) = longest {
            return Some(matched);
        }
    }
    for &priority_key in GENERIC_BUCKET_KEYS_BY_PRIORITY {
        if let Some((_, found)) = live.iter().find(|(k, _)| k == priority_key) {
            return Some(found.clone());
        }
    }
    None
}

pub fn parse_account(p: &Map<String, Value>, payload: &Value, current_ms: f64) -> Result<Account, String> {
    let mut a = empty_account(p);
    let empty_map = Map::new();
    let raw = payload.as_object().unwrap_or(&empty_map);
    if a.service == ServiceKind::Antigravity {
        if raw.get("providerId").and_then(Value::as_str) != Some("antigravity") {
            return Err("Antigravity account mismatch".to_string());
        }
        if raw.get("status").and_then(Value::as_str) == Some("ready") {
            let snapshot = raw.get("snapshot").and_then(Value::as_object).unwrap_or(&empty_map);
            a.updated_at = positive_timestamp(snapshot.get("fetchedAtMs"));
            let mut seen = std::collections::HashSet::new();
            if let Some(windows) = snapshot.get("windows").and_then(Value::as_array) {
                for item in windows.iter().take(32) {
                    let Some(w) = item.as_object() else { continue };
                    let Some(minutes @ (300 | 10080)) = w.get("minutes").and_then(Value::as_i64) else { continue };
                    let group = bounded_text(w.get("group"), "");
                    let Some(remaining) = finite_number(w.get("remaining")).filter(|r| (0.0..=100.0).contains(r)) else { continue };
                    if group.trim().is_empty() || !seen.insert((group.clone(), minutes)) { continue; }
                    a.windows.push(Quota {
                        minutes: Some(minutes), remaining, label: Some(group),
                        resets_at: positive_timestamp(w.get("resetsAtMs")).map(|ms| ms / 1000.0),
                    });
                }
            }
        }
        if a.windows.is_empty() {
            a.failed = true;
            a.error = Some("暂未读到 Agy 额度，请确认远端 CLI 已登录且能联网。".to_string());
        }
        return Ok(a);
    }
    let builtin = match a.service {
        ServiceKind::Claude => "anthropic",
        ServiceKind::ChatGPT => "openai",
        ServiceKind::Antigravity => unreachable!(),
    };
    let resp_provider_id = raw.get("providerId");
    let has_provider_id = resp_provider_id.is_some() && !resp_provider_id.unwrap().is_null();
    let matches_id = resp_provider_id.and_then(Value::as_str) == Some(a.id.as_str());
    if (has_provider_id && !matches_id) || (a.id != builtin && !matches_id) {
        return Err("远端版本无法区分这个独立账号，请更新远端 Cindy".to_string());
    }

    let mut add = |used: Option<&Value>, minutes: Option<i64>, reset: Option<&Value>, label: Option<String>| {
        let Some(used_val) = finite_number(used) else {
            return;
        };
        let remaining = (100.0 - used_val).clamp(0.0, 100.0);
        a.windows.push(Quota {
            minutes,
            remaining,
            resets_at: positive_timestamp(reset),
            label,
        });
    };

    match a.service {
        ServiceKind::Claude => {
            a.plan = format_claude_plan(
                raw.get("subscriptionType").and_then(Value::as_str),
                raw.get("planTier").and_then(Value::as_str),
                raw.get("planDisplayName").and_then(Value::as_str),
            ).unwrap_or_default();
            a.updated_at = positive_timestamp(raw.get("updatedAt"));
            for (key, minutes) in [("fiveHour", 300_i64), ("sevenDay", 10080_i64)] {
                if let Some(w) = raw.get(key).and_then(Value::as_object) {
                    add(w.get("utilization"), Some(minutes), w.get("resetsAt"), None);
                }
            }
            if let Some(scoped) = raw.get("scoped").and_then(Value::as_array) {
                for item in scoped {
                    if let Some(w) = item.as_object() {
                        let label = bounded_text(w.get("modelDisplayName"), "模型专项");
                        add(w.get("utilization"), Some(10080), w.get("resetsAt"), Some(label));
                    }
                }
            }
        }
        ServiceKind::ChatGPT => {
            let selected = select_codex_usage_for_model(
                raw.get("rateLimits"),
                raw.get("rateLimitsByLimitId"),
                raw.get("appServerBuckets"),
                None,
                current_ms,
            );
            a.plan = raw
                .get("account")
                .and_then(Value::as_object)
                .and_then(|acc| format_codex_plan(acc.get("planType").and_then(Value::as_str)))
                .unwrap_or_default();
            if let Some(bucket) = selected {
                a.updated_at = positive_timestamp(bucket.get("updatedAt"));
                for key in ["primary", "secondary"] {
                    if let Some(w) = bucket.get(key).and_then(Value::as_object) {
                        let minutes = finite_number(w.get("windowMinutes"))
                            .filter(|&m| m > 0.0)
                            .map(|m| m as i64);
                        add(w.get("usedPercent"), minutes, w.get("resetsAt"), None);
                    }
                }
            }
        }
        ServiceKind::Antigravity => unreachable!(),
    }
    Ok(a)
}

pub fn format_claude_plan(subscription_type: Option<&str>, plan_tier: Option<&str>, display_name: Option<&str>) -> Option<String> {
    let display = display_name.map(str::trim).unwrap_or("");
    let subscription = subscription_type.map(str::trim).unwrap_or("");
    let generic_max = display.eq_ignore_ascii_case("max") && subscription.eq_ignore_ascii_case("max");
    if !display.is_empty() && !generic_max {
        return Some(display.chars().take(80).collect());
    }
    if subscription.is_empty() {
        return None;
    }
    if subscription.eq_ignore_ascii_case("max") {
        match plan_tier {
            Some("max_5x") => return Some("Max 5×".to_string()),
            Some("max_20x") => return Some("Max 20×".to_string()),
            _ => {}
        }
    }
    if !display.is_empty() {
        return Some(display.to_string());
    }
    let known = match subscription.to_ascii_lowercase().as_str() {
        "max" => Some("Max"),
        "pro" => Some("Pro"),
        "team" => Some("Team"),
        "enterprise" => Some("Enterprise"),
        _ => None,
    };
    Some(known.map(str::to_string).unwrap_or_else(|| capitalize(&subscription.chars().take(80).collect::<String>())))
}

pub fn format_codex_plan(plan_type: Option<&str>) -> Option<String> {
    let plan = plan_type.map(str::trim).filter(|plan| !plan.is_empty())?;
    let known = match plan.to_ascii_lowercase().as_str() {
        "free" => Some("Free"),
        "go" => Some("Go"),
        "plus" => Some("Plus"),
        "pro" => Some("Pro"),
        "prolite" => Some("Pro Lite"),
        "team" => Some("Team"),
        "self_serve_business_usage_based" => Some("Self Serve Business Usage Based"),
        "business" => Some("Business"),
        "enterprise_cbp_usage_based" => Some("Enterprise CBP Usage Based"),
        "enterprise" => Some("Enterprise"),
        "edu" => Some("Edu"),
        "unknown" => Some("Unknown"),
        _ => None,
    };
    if let Some(known) = known {
        return Some(known.to_string());
    }
    let spaced: String = plan.chars().take(80).map(|c| if c == '_' || c == '-' { ' ' } else { c }).collect();
    Some(spaced.split(' ').filter(|w| !w.is_empty()).map(capitalize).collect::<Vec<_>>().join(" "))
}

fn capitalize(word: &str) -> String {
    let mut chars = word.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}

const MAX_POOL_ACCOUNTS: usize = 64;

pub fn subscription_pool_kind(p: &Map<String, Value>) -> Option<&str> {
    p.get("subscriptionAccountPool")
        .and_then(Value::as_str)
        .filter(|kind| matches!(*kind, "anthropic" | "openai"))
}

pub fn provider_identity(p: &Map<String, Value>) -> Option<String> {
    ["subscriptionAccount", "openAiAccount"].iter().find_map(|key| {
        p.get(*key)?.get("identity")?.as_str().map(str::trim)
            .filter(|id| !id.is_empty()).map(|id| id.chars().take(200).collect())
    })
}

pub fn reads_subscription_pool(p: &Map<String, Value>) -> bool {
    let id = p.get("id").and_then(Value::as_str).unwrap_or("");
    matches!(id, "anthropic" | "openai")
        || subscription_pool_kind(p).is_some()
        || p.get("subscriptionPool").is_some_and(|v| matches!(v, Value::String(s) if !s.is_empty()) || v == &Value::Bool(true))
}

pub fn parse_pool_members(p: &Map<String, Value>, pool: &Value, current_ms: f64) -> Option<Vec<Account>> {
    let base = empty_account(p);
    let pool = pool.as_object()?;
    if base.id.is_empty() || pool.get("providerId").and_then(Value::as_str) != Some(base.id.as_str()) {
        return None;
    }
    if pool.get("configured").and_then(Value::as_bool) == Some(false) {
        return None;
    }
    let members = pool.get("accounts")?.as_array()?;
    let mut ids = std::collections::HashSet::new();
    let mut keys = std::collections::HashSet::new();
    let mut out = Vec::new();
    for item in members.iter().take(MAX_POOL_ACCOUNTS) {
        let Some(member) = item.as_object() else { continue };
        let Some(account_id) = member.get("id").and_then(Value::as_str)
            .filter(|id| !id.is_empty() && id.len() <= 200) else { continue };
        let identity_empty = member
            .get("identity")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .is_empty();
        if account_id == "default"
            && member.get("status").and_then(Value::as_str) == Some("signed-out")
            && member.get("running").and_then(Value::as_u64).unwrap_or(0) == 0
            && identity_empty
        {
            continue;
        }
        if !ids.insert(account_id) { continue; }
        if let Some(key) = member.get("accountKey").and_then(Value::as_str).filter(|key| !key.is_empty()) {
            if !keys.insert(key) { continue; }
        }
        out.push(pool_member_account(p, &base, account_id, member, current_ms));
    }
    (!out.is_empty()).then_some(out)
}

fn pool_member_account(
    p: &Map<String, Value>,
    base: &Account,
    account_id: &str,
    member: &Map<String, Value>,
    current_ms: f64,
) -> Account {
    let text = |key: &str| member.get(key).and_then(Value::as_str).map(str::trim)
        .filter(|value| !value.is_empty()).map(|value| value.chars().take(80).collect::<String>());
    let usage = member.get("usage").and_then(Value::as_object);
    let read = match base.service {
        ServiceKind::Claude => usage.and_then(|u| u.get("claude")).and_then(Value::as_object).and_then(|claude| {
            let mut payload = claude.clone();
            payload.insert("providerId".to_string(), Value::String(base.id.clone()));
            parse_account(p, &Value::Object(payload), current_ms).ok()
        }),
        ServiceKind::ChatGPT => usage.and_then(|u| u.get("codex")).and_then(Value::as_object).and_then(|codex| {
            let payload = serde_json::json!({
                "providerId": base.id,
                "appServerBuckets": codex.get("buckets").cloned().unwrap_or(Value::Null),
                "account": { "planType": codex.get("planType").cloned().unwrap_or(Value::Null) },
            });
            parse_account(p, &payload, current_ms).ok()
        }),
        ServiceKind::Antigravity => usage.and_then(|u| u.get("plugin")).and_then(Value::as_object)
            .map(|plugin| engine_usage_account(base, plugin)),
    };
    let mut account = read.unwrap_or_else(|| base.clone());
    account.id = format!("{}:{}", base.id, account_id);
    account.name = match text("label").or_else(|| text("identity")) {
        Some(who) => format!("{} · {}", base.name, who),
        None => base.name.clone(),
    };
    if let Some(plan) = match base.service {
        ServiceKind::Claude => format_claude_plan(
            member.get("plan").and_then(Value::as_str),
            member.get("planTier").and_then(Value::as_str),
            member.get("planDisplayName").and_then(Value::as_str),
        ),
        ServiceKind::ChatGPT => format_codex_plan(
            member.get("planType").and_then(Value::as_str).or_else(|| member.get("plan").and_then(Value::as_str)),
        ),
        ServiceKind::Antigravity => text("planDisplayName").or_else(|| text("plan")),
    } {
        account.plan = plan;
    }
    account.identity = text("identity");
    if account.windows.is_empty() {
        account.failed = true;
        account.error = Some(if member.get("status").and_then(Value::as_str) == Some("signed-out") {
            "这个账号需要在远端 Cindy 重新登录。".to_string()
        } else {
            "暂未读到这个账号的额度。".to_string()
        });
    }
    account
}

fn engine_usage_account(base: &Account, usage: &Map<String, Value>) -> Account {
    let mut account = base.clone();
    account.updated_at = positive_timestamp(usage.get("updatedAt"));
    let mut seen = std::collections::HashSet::new();
    for item in usage.get("windows").and_then(Value::as_array).into_iter().flatten().take(32) {
        let Some(w) = item.as_object() else { continue };
        let Some(minutes @ (300 | 10080)) = w.get("windowMinutes").and_then(Value::as_i64) else { continue };
        let label = bounded_text(w.get("label"), "");
        let group = label.rsplit_once(" · ").map(|(group, _)| group.to_string()).unwrap_or(label);
        let Some(remaining) = finite_number(w.get("remainingPercent")).filter(|r| (0.0..=100.0).contains(r)) else { continue };
        if group.trim().is_empty() || !seen.insert((group.clone(), minutes)) { continue; }
        account.windows.push(Quota {
            minutes: Some(minutes), remaining, label: Some(group),
            resets_at: positive_timestamp(w.get("resetsAt")).map(|ms| ms / 1000.0),
        });
    }
    account
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn current_quota(q: Option<&Quota>, current_ms: f64) -> bool {
    match q {
        None => false,
        Some(quota) => quota.resets_at.map_or(true, |r| r * 1000.0 > current_ms),
    }
}

#[cfg_attr(not(test), allow(dead_code))]
pub fn missing_reset_text(q: &Quota) -> &'static str {
    if (q.remaining - 100.0).abs() < f64::EPSILON {
        "当前未使用 · 来源未返回重置时间"
    } else {
        "来源未返回重置时间"
    }
}

fn require_valid_string(obj: &Map<String, Value>, key: &str) -> Result<String, String> {
    let s = obj
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| "请填写有效的登录信息".to_string())?;
    if s.trim().is_empty() || s.chars().count() > 254 {
        return Err("请填写有效的登录信息".to_string());
    }
    Ok(s.to_string())
}

fn require_valid_device_ids(obj: &Map<String, Value>) -> Result<Vec<String>, String> {
    let arr = obj
        .get("deviceIds")
        .and_then(Value::as_array)
        .ok_or_else(|| "请选择有效的电脑".to_string())?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let Some(id) = item.as_str() else {
            return Err("请选择有效的电脑".to_string());
        };
        if id.trim().is_empty() || id.chars().count() > 254 {
            return Err("请选择有效的电脑".to_string());
        }
        out.push(id.to_string());
    }
    Ok(out)
}

fn ensure_only_keys(obj: &Map<String, Value>, allowed: &[&str]) -> Result<(), String> {
    for key in obj.keys() {
        if key != "kind" && !allowed.contains(&key.as_str()) {
            return Err("操作格式不正确".to_string());
        }
    }
    Ok(())
}

pub fn validate_command(value: &Value) -> Result<Command, String> {
    let obj = value
        .as_object()
        .ok_or_else(|| "操作格式不正确".to_string())?;
    let kind = obj
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| "操作格式不正确".to_string())?;

    match kind {
        "state" => {
            ensure_only_keys(obj, &[])?;
            Ok(Command::State)
        }
        "refresh" => {
            ensure_only_keys(obj, &[])?;
            Ok(Command::Refresh)
        }
        "cancel" => {
            ensure_only_keys(obj, &[])?;
            Ok(Command::Cancel)
        }
        "logout" => {
            ensure_only_keys(obj, &[])?;
            Ok(Command::Logout)
        }
        "hide" => {
            ensure_only_keys(obj, &[])?;
            Ok(Command::Hide)
        }
        "quit" => {
            ensure_only_keys(obj, &[])?;
            Ok(Command::Quit)
        }
        "sso-send-code" => {
            ensure_only_keys(obj, &[])?;
            Ok(Command::SsoSendCode)
        }
        "sso" => {
            ensure_only_keys(obj, &["org"])?;
            Ok(Command::Sso {
                org: require_valid_string(obj, "org")?,
            })
        }
        "connection" => {
            ensure_only_keys(obj, &["id"])?;
            Ok(Command::Connection {
                id: require_valid_string(obj, "id")?,
            })
        }
        "account" => {
            ensure_only_keys(obj, &["id"])?;
            Ok(Command::Account {
                id: require_valid_string(obj, "id")?,
            })
        }
        "send-code" => {
            ensure_only_keys(obj, &["identifier"])?;
            Ok(Command::SendCode {
                identifier: require_valid_string(obj, "identifier")?,
            })
        }
        "verify-code" => {
            ensure_only_keys(obj, &["identifier", "code"])?;
            Ok(Command::VerifyCode {
                identifier: require_valid_string(obj, "identifier")?,
                code: require_valid_string(obj, "code")?,
            })
        }
        "sso-verify" => {
            ensure_only_keys(obj, &["code"])?;
            Ok(Command::SsoVerify {
                code: require_valid_string(obj, "code")?,
            })
        }
        "select-devices" => {
            ensure_only_keys(obj, &["deviceIds"])?;
            Ok(Command::SelectDevices {
                device_ids: require_valid_device_ids(obj)?,
            })
        }
        "reorder-devices" => {
            ensure_only_keys(obj, &["deviceIds"])?;
            Ok(Command::ReorderDevices {
                device_ids: require_valid_device_ids(obj)?,
            })
        }
        "set-provider-enabled" => {
            ensure_only_keys(obj, &["providerId", "enabled"])?;
            let enabled = obj
                .get("enabled")
                .and_then(Value::as_bool)
                .ok_or_else(|| "操作格式不正确".to_string())?;
            Ok(Command::SetProviderEnabled {
                provider_id: require_valid_string(obj, "providerId")?,
                enabled,
            })
        }
        _ => Err("不支持的操作".to_string()),
    }
}

pub fn tray_window_position(tray: IntRect, work_area: IntRect, size: (i32, i32)) -> (i32, i32) {
    let (width, height) = size;
    let center_x = tray.x as f64 + tray.width as f64 / 2.0 - width as f64 / 2.0;
    let min_x = work_area.x as f64;
    let max_x = (work_area.x + work_area.width - width) as f64;
    let x = center_x.min(max_x).max(min_x).round() as i32;

    let desired_y = (tray.y + tray.height + 8) as f64;
    let min_y = work_area.y as f64;
    let max_y = (work_area.y + work_area.height - height) as f64;
    let y = desired_y.min(max_y).max(min_y).round() as i32;
    (x, y)
}

pub fn demo_snapshot() -> Snapshot {
    let now = now_ms();
    let reset = |hours: f64| now / 1000.0 + hours * 3600.0;
    let agy = Account {
        id: "antigravity".into(), provider_id: "antigravity".into(), name: "Agy".into(), service: ServiceKind::Antigravity,
        plan: String::new(), updated_at: Some(now), failed: false, error: None, identity: None,
        windows: [
            ("Gemini Models", 300, 92.0, 3.0),
            ("Gemini Models", 10080, 72.0, 112.0),
            ("Claude and GPT models", 300, 100.0, 4.0),
            ("Claude and GPT models", 10080, 100.0, 118.0),
        ].into_iter().map(|(group, minutes, remaining, hours)| Quota {
            minutes: Some(minutes), remaining, resets_at: Some(reset(hours)), label: Some(group.into()),
        }).collect(),
    };
    let mut snapshot = Snapshot {
        signed_in: true,
        busy: false,
        error: None,
        demo: true,
        login: LoginView::Idle,
        updated_at: Some(now),
        selected_device_ids: Vec::new(),
        device_order: Vec::new(),
        disabled_providers: Vec::new(),
        devices: vec![
            Device {
                device_id: "demo-mbp".to_string(),
                name: "M5 MacBook Pro".to_string(),
                platform: "darwin".to_string(),
                online: true,
                remote_control_enabled: true,
                error: None,
                checked_at: Some(now),
                providers: Vec::new(),
                accounts: vec![
                    Account {
                        id: "anthropic".to_string(),
                        provider_id: "anthropic".to_string(),
                        name: "Claude 工作账号".to_string(),
                        service: ServiceKind::Claude,
                        plan: "Max 20×".to_string(),
                        updated_at: Some(now),
                        failed: false,
                        error: None,
                        identity: Some("work@example.com".to_string()),
                        windows: vec![
                            Quota {
                                minutes: Some(300),
                                remaining: 68.0,
                                resets_at: Some(reset(2.3)),
                                label: None,
                            },
                            Quota {
                                minutes: Some(10080),
                                remaining: 42.0,
                                resets_at: Some(reset(51.0)),
                                label: None,
                            },
                            Quota {
                                minutes: Some(10080),
                                remaining: 73.0,
                                resets_at: Some(reset(51.0)),
                                label: Some("Sonnet".to_string()),
                            },
                        ],
                    },
                    Account {
                        id: "openai".to_string(),
                        provider_id: "openai".to_string(),
                        name: "ChatGPT 个人账号".to_string(),
                        service: ServiceKind::ChatGPT,
                        plan: "Pro".to_string(),
                        updated_at: Some(now),
                        failed: false,
                        error: None,
                        identity: None,
                        windows: vec![
                            Quota {
                                minutes: Some(300),
                                remaining: 22.0,
                                resets_at: Some(reset(3.1)),
                                label: None,
                            },
                            Quota {
                                minutes: Some(10080),
                                remaining: 76.0,
                                resets_at: Some(reset(74.0)),
                                label: None,
                            },
                        ],
                    },
                    agy,
                ],
            },
            Device {
                device_id: "demo-studio".to_string(),
                name: "办公室 Mac Studio".to_string(),
                platform: "darwin".to_string(),
                online: false,
                remote_control_enabled: true,
                error: None,
                checked_at: None,
                accounts: Vec::new(),
                providers: Vec::new(),
            },
        ],
    };
    for device in &mut snapshot.devices {
        let mut entries: Vec<ProviderEntry> = device.accounts.iter().map(ProviderEntry::of).collect();
        attach_account_labels(&mut entries, &device.accounts, &[]);
        device.providers = entries;
    }
    snapshot
}
