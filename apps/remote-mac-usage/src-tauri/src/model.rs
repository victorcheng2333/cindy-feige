use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

pub const CODEX_DEFAULT_LIMIT_BUCKET: &str = "__default__";
pub const MAX_ACCOUNT_ORDER: usize = 200;
pub const SIGNED_OUT_ERROR: &str = "这个账号需要在远端 Cindy 重新登录。";
pub const STALE_READING_ERROR: &str = "本次刷新失败，显示上次读取的额度。";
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
    Plugin,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub provider_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pool_account_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_key: Option<String>,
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
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cached: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountOrderEntry {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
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
    #[serde(default)]
    pub accounts: Vec<Account>,
    #[serde(default)]
    pub refreshing_account_ids: Vec<String>,
    pub devices: Vec<Device>,
    pub updated_at: Option<f64>,
    #[serde(default)]
    pub cached_at: Option<f64>,
    pub demo: bool,
    pub selected_device_ids: Vec<String>,
    pub device_order: Vec<String>,
    pub disabled_providers: Vec<String>,
    #[serde(skip)]
    pub account_order: Vec<AccountOrderEntry>,
    #[serde(skip)]
    pub cached_since: Option<f64>,
}

impl Snapshot {
    pub fn initial() -> Self {
        Self {
            signed_in: false,
            busy: false,
            error: None,
            login: LoginView::Idle,
            accounts: Vec::new(),
            refreshing_account_ids: Vec::new(),
            devices: Vec::new(),
            updated_at: None,
            cached_at: None,
            demo: false,
            selected_device_ids: Vec::new(),
            device_order: Vec::new(),
            disabled_providers: Vec::new(),
            account_order: Vec::new(),
            cached_since: None,
        }
    }

    pub fn has_readable_device(&self) -> bool {
        self.devices.iter().any(|d| d.online && d.remote_control_enabled)
    }

    pub fn update_accounts(&mut self, current_ms: f64) {
        let accounts = if self.has_readable_device() {
            deduplicate_accounts(&self.devices, current_ms)
        } else {
            if self.cached_at.is_none() {
                self.cached_since = self.updated_at;
            }
            for account in self.devices.iter_mut().flat_map(|d| d.accounts.iter_mut()) {
                account.cached = true;
            }
            let last: Vec<Device> = self
                .devices
                .iter()
                .cloned()
                .map(|d| Device { online: true, remote_control_enabled: true, ..d })
                .collect();
            deduplicate_accounts(&last, current_ms)
        };
        self.accounts = apply_account_order(accounts, &self.account_order);
        self.cached_at = if self.accounts.iter().any(|a| a.cached) { self.cached_since } else { None };
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    State,
    Refresh,
    RefreshAccount { id: String },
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
    ReorderAccounts { account_ids: Vec<String> },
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

pub fn is_antigravity_provider_id(id: &str) -> bool {
    if id == "antigravity" {
        return true;
    }
    let Some(suffix) = id.strip_prefix("antigravity-") else {
        return false;
    };
    suffix.len() == 8 && suffix.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

pub fn antigravity_providers(raw: &Value) -> Vec<Map<String, Value>> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    if let Some(providers) = raw
        .as_object()
        .and_then(|o| o.get("providers"))
        .and_then(Value::as_array)
    {
        for value in providers {
            let Some(p) = value.as_object() else { continue };
            let Some(id) = p.get("id").and_then(Value::as_str) else { continue };
            if !is_antigravity_provider_id(id) {
                continue;
            }
            let connected = p.get("connected").and_then(Value::as_bool) == Some(true);
            let removed = p.get("removed").and_then(Value::as_bool).unwrap_or(false);
            let suspended = p.get("suspended").and_then(Value::as_bool).unwrap_or(false);
            let alias = p.get("subscriptionPoolAlias").and_then(Value::as_bool).unwrap_or(false);
            if connected && !removed && !suspended && !alias && seen.insert(id.to_string()) {
                out.push(p.clone());
            }
        }
    }
    if seen.insert("antigravity".to_string()) {
        out.insert(0, Map::from_iter([("id".to_string(), Value::String("antigravity".to_string()))]));
    }
    out
}

pub fn is_plugin_engine_provider_id(id: &str) -> bool {
    id.starts_with("acp-plugin:")
}

pub fn plugin_engine_key_from_provider_id(provider_id: &str) -> Option<&str> {
    provider_id
        .strip_prefix("acp-plugin:")
        .map(|rest| rest.split('@').next().unwrap_or(rest))
        .filter(|key| !key.is_empty())
}

pub fn plugin_engine_slug(provider_id: &str) -> String {
    let key = plugin_engine_key_from_provider_id(provider_id).unwrap_or(provider_id);
    let cleaned = key
        .strip_prefix("_ns__local__")
        .or_else(|| key.strip_prefix("_ns__"))
        .unwrap_or(key);
    cleaned.to_lowercase()
}

pub struct PluginEngineSummary {
    pub key: String,
    pub provider_id: String,
    pub name: String,
    pub has_accounts: bool,
}

pub fn plugin_engines_with_usage(raw: &Value) -> Vec<PluginEngineSummary> {
    let Some(items) = raw.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in items.iter().take(64) {
        let Some(obj) = item.as_object() else { continue };
        if obj.get("reportsUsage").and_then(Value::as_bool) != Some(true) {
            continue;
        }
        if obj.get("suspended").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        if obj.get("accountProviderOf").and_then(Value::as_str).is_some() {
            continue;
        }
        let avail_state = obj
            .get("availability")
            .and_then(Value::as_object)
            .and_then(|a| a.get("state"))
            .and_then(Value::as_str);
        if avail_state == Some("unavailable") {
            continue;
        }
        let Some(key) = obj.get("key").and_then(Value::as_str).filter(|k| !k.is_empty() && !k.contains('~')) else {
            continue;
        };
        let Some(provider_id) = obj.get("providerId").and_then(Value::as_str).filter(|id| is_plugin_engine_provider_id(id)) else {
            continue;
        };
        if !seen.insert(provider_id.to_string()) {
            continue;
        }
        let name = bounded_text(obj.get("name"), "Plugin");
        let has_accounts = obj
            .get("accounts")
            .and_then(Value::as_object)
            .and_then(|a| a.get("methods"))
            .and_then(Value::as_array)
            .is_some_and(|methods| !methods.is_empty());
        out.push(PluginEngineSummary {
            key: key.to_string(),
            provider_id: provider_id.to_string(),
            name,
            has_accounts,
        });
    }
    out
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
    if is_plugin_engine_provider_id(&id) {
        return Account {
            provider_id: id.clone(),
            id,
            pool_account_id: None,
            account_key: None,
            name: bounded_text(p.get("name"), "Plugin"),
            service: ServiceKind::Plugin,
            plan: String::new(),
            windows: Vec::new(),
            updated_at: None,
            failed: false,
            error: None,
            identity: None,
            cached: false,
        };
    }
    if is_antigravity_provider_id(&id) {
        return Account {
            provider_id: id.clone(),
            id,
            pool_account_id: None,
            account_key: None,
            name: "Antigravity".to_string(),
            service: ServiceKind::Antigravity,
            plan: String::new(),
            windows: Vec::new(),
            updated_at: None,
            failed: false,
            error: None,
            identity: None,
            cached: false,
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
        pool_account_id: None,
        account_key: None,
        name: bounded_text(p.get("name"), if openai { "Codex" } else { "Claude" }),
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
        cached: false,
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

pub fn codex_account_display_key(email: &str, workspace_id: &str) -> Option<String> {
    let trimmed_email = email.trim().to_lowercase();
    let trimmed_workspace = workspace_id.trim();
    if trimmed_email.is_empty() || trimmed_workspace.is_empty() {
        return None;
    }
    let payload = serde_json::to_string(&["openai", trimmed_email.as_str(), trimmed_workspace]).ok()?;
    let digest = Sha256::digest(payload.as_bytes());
    Some(digest.iter().map(|b| format!("{b:02x}")).collect())
}

pub fn provider_account_key(p: &Map<String, Value>) -> Option<String> {
    p.get("openAiAccount")
        .and_then(|v| v.get("accountKey"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|k| !k.is_empty())
        .map(|k| k.chars().take(200).collect())
}

pub fn parse_account(p: &Map<String, Value>, payload: &Value, current_ms: f64) -> Result<Account, String> {
    let mut a = empty_account(p);
    let empty_map = Map::new();
    let raw = payload.as_object().unwrap_or(&empty_map);
    if a.service == ServiceKind::Plugin {
        let Some(obj) = payload.as_object() else {
            return Ok(Account { failed: true, ..a });
        };
        let parsed = engine_usage_account(&a, obj);
        return if parsed.windows.is_empty() {
            Ok(Account { failed: true, error: Some("暂未读到插件额度。".to_string()), ..parsed })
        } else {
            Ok(parsed)
        };
    }
    if a.service == ServiceKind::Antigravity {
        let expected = a.provider_id.as_str();
        let actual = raw.get("providerId").and_then(Value::as_str);
        if actual != Some(expected) && !(expected == "antigravity" && actual == Some("antigravity")) {
            return Err("Antigravity account mismatch".to_string());
        }
        if let Some(id) = raw.get("identity").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            a.identity = Some(id.chars().take(200).collect());
        }
        if let Some(plan) = raw.get("plan").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            a.plan = plan.chars().take(80).collect();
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
            a.error = Some("暂未读到 Antigravity 额度，请确认远端 CLI 已登录且能联网。".to_string());
        }
        return Ok(a);
    }
    let builtin = match a.service {
        ServiceKind::Claude => "anthropic",
        ServiceKind::ChatGPT => "openai",
        ServiceKind::Antigravity | ServiceKind::Plugin => unreachable!(),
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
            if let Some(fp) = raw
                .get("accountFingerprint")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|fp| !fp.is_empty() && !fp.starts_with("home:"))
            {
                a.account_key = Some(fp.chars().take(200).collect());
            }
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
            let acc_obj = raw.get("account").and_then(Value::as_object);
            a.plan = acc_obj
                .and_then(|acc| format_codex_plan(acc.get("planType").and_then(Value::as_str)))
                .unwrap_or_default();
            let raw_email = acc_obj
                .and_then(|acc| acc.get("email"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|e| !e.is_empty())
                .map(|e| e.chars().take(200).collect::<String>());
            let raw_account_id = acc_obj
                .and_then(|acc| acc.get("accountId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty());
            a.identity = raw_email.or_else(|| provider_identity(p));
            a.account_key = provider_account_key(p)
                .or_else(|| {
                    let email = a.identity.as_deref()?;
                    let acct_id = raw_account_id?;
                    codex_account_display_key(email, acct_id)
                })
                .or_else(|| raw_account_id.map(|id| id.chars().take(200).collect()));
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
        ServiceKind::Antigravity | ServiceKind::Plugin => unreachable!(),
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
        ServiceKind::Antigravity | ServiceKind::Plugin => usage.and_then(|u| u.get("plugin")).and_then(Value::as_object)
            .map(|plugin| engine_usage_account(base, plugin)),
    };
    let mut account = read.unwrap_or_else(|| base.clone());
    account.id = format!("{}:{}", base.id, account_id);
    account.pool_account_id = Some(account_id.to_string());
    if let Some(key) = member
        .get("accountKey")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|k| !k.is_empty() && !k.starts_with("home:"))
    {
        account.account_key = Some(key.chars().take(200).collect());
    }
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
        ServiceKind::Antigravity | ServiceKind::Plugin => text("planDisplayName").or_else(|| text("plan")),
    } {
        account.plan = plan;
    }
    account.identity = text("identity");
    if account.windows.is_empty() {
        account.failed = true;
        account.error = Some(if member.get("status").and_then(Value::as_str) == Some("signed-out") {
            SIGNED_OUT_ERROR.to_string()
        } else {
            "暂未读到这个账号的额度。".to_string()
        });
    }
    account
}

pub fn engine_usage_account(base: &Account, usage: &Map<String, Value>) -> Account {
    let mut account = base.clone();
    account.updated_at = positive_timestamp(usage.get("updatedAt"));
    let mut seen = std::collections::HashSet::new();
    for item in usage.get("windows").and_then(Value::as_array).into_iter().flatten().take(32) {
        let Some(w) = item.as_object() else { continue };
        let Some(remaining) = finite_number(w.get("remainingPercent")).filter(|r| (0.0..=100.0).contains(r)) else { continue };
        let raw_minutes = w.get("windowMinutes").and_then(Value::as_i64).filter(|m| *m > 0);
        if base.service == ServiceKind::Antigravity {
            let Some(minutes @ (300 | 10080)) = raw_minutes else { continue };
            let label = bounded_text(w.get("label"), "");
            let group = label.rsplit_once(" · ").map(|(group, _)| group.to_string()).unwrap_or(label);
            if group.trim().is_empty() || !seen.insert((group.clone(), Some(minutes))) { continue; }
            account.windows.push(Quota {
                minutes: Some(minutes), remaining, label: Some(group),
                resets_at: positive_timestamp(w.get("resetsAt")).map(|ms| ms / 1000.0),
            });
        } else {
            let raw_label = bounded_text(w.get("label"), "").trim().to_string();
            let redundant = raw_minutes.is_some()
                && matches!(raw_label.to_lowercase().as_str(), "weekly" | "week" | "7d" | "monthly" | "month" | "30d" | "daily" | "day" | "24h" | "5h" | "five_hour" | "plan");
            let label = if redundant || raw_label.is_empty() { None } else { Some(raw_label) };
            let dedup_label = label.clone().unwrap_or_default();
            if !seen.insert((dedup_label, raw_minutes)) { continue; }
            account.windows.push(Quota {
                minutes: raw_minutes, remaining, label,
                resets_at: positive_timestamp(w.get("resetsAt")).map(|ms| ms / 1000.0),
            });
        }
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
        "refresh-account" => {
            ensure_only_keys(obj, &["id"])?;
            Ok(Command::RefreshAccount {
                id: require_valid_string(obj, "id")?,
            })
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
        "reorder-accounts" => {
            ensure_only_keys(obj, &["accountIds"])?;
            let ids = obj
                .get("accountIds")
                .and_then(Value::as_array)
                .filter(|list| list.len() <= MAX_ACCOUNT_ORDER)
                .ok_or_else(|| "操作格式不正确".to_string())?;
            let account_ids = ids
                .iter()
                .map(|id| id.as_str().filter(|s| !s.is_empty() && s.chars().count() <= 400).map(str::to_string))
                .collect::<Option<Vec<String>>>()
                .ok_or_else(|| "操作格式不正确".to_string())?;
            Ok(Command::ReorderAccounts { account_ids })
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

pub fn raw_account_key(device_id: &str, account: &Account) -> String {
    let email = account
        .identity
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);
    let key = account
        .account_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with("home:"));
    match account.service {
        ServiceKind::Claude => {
            if let Some(email) = email {
                format!("claude:email:{email}")
            } else if let Some(key) = key {
                format!("claude:key:{key}")
            } else {
                format!("claude:raw:{device_id}:{}", account.id)
            }
        }
        ServiceKind::ChatGPT => {
            if let Some(key) = key {
                format!("codex:key:{key}")
            } else if let Some(email) = email {
                format!("codex:email:{email}")
            } else {
                format!("codex:raw:{device_id}:{}", account.id)
            }
        }
        ServiceKind::Antigravity => {
            if let Some(email) = email {
                format!("agy:email:{email}")
            } else if let Some(key) = key {
                format!("agy:key:{key}")
            } else {
                format!("agy:raw:{device_id}:{}", account.id)
            }
        }
        ServiceKind::Plugin => {
            let slug = plugin_engine_slug(&account.provider_id);
            if let Some(email) = email {
                format!("plugin:{slug}:email:{email}")
            } else if let Some(key) = key {
                format!("plugin:{slug}:key:{key}")
            } else {
                format!("plugin:{slug}:raw:{device_id}:{}", account.id)
            }
        }
    }
}

pub fn resolved_account_keys(devices: &[Device]) -> HashMap<(String, String), String> {
    let mut codex_keys_by_email: HashMap<String, HashSet<String>> = HashMap::new();
    for dev in devices {
        if !dev.online || !dev.remote_control_enabled {
            continue;
        }
        for acc in &dev.accounts {
            if acc.service == ServiceKind::ChatGPT {
                if let (Some(email), Some(key)) = (
                    acc.identity.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    acc.account_key.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                ) {
                    codex_keys_by_email
                        .entry(email.to_lowercase())
                        .or_default()
                        .insert(format!("codex:key:{key}"));
                }
            }
        }
    }
    let mut resolved = HashMap::new();
    for dev in devices {
        if !dev.online || !dev.remote_control_enabled {
            continue;
        }
        for acc in &dev.accounts {
            let mut key = raw_account_key(&dev.device_id, acc);
            if let Some(email) = key.strip_prefix("codex:email:") {
                if let Some(keys) = codex_keys_by_email.get(email) {
                    if keys.len() == 1 {
                        if let Some(sole) = keys.iter().next() {
                            key = sole.clone();
                        }
                    }
                }
            }
            resolved.insert((dev.device_id.clone(), acc.id.clone()), key);
        }
    }
    resolved
}

fn account_rank_tuple(account: &Account, current_ms: f64) -> (u8, u8, u8, u8, i64, usize) {
    let has_live = !account.failed && account.windows.iter().any(|w| current_quota(Some(w), current_ms));
    let has_any = !account.failed && !account.windows.is_empty();
    let not_failed = !account.failed;
    let updated = account.updated_at.map(|t| t as i64).unwrap_or(-1);
    (
        u8::from(has_live),
        u8::from(has_any),
        u8::from(not_failed),
        u8::from(!account.cached),
        updated,
        account.windows.len(),
    )
}

fn dated_windows<'a>(acc: &'a Account, current_ms: f64) -> Vec<&'a Quota> {
    acc.windows
        .iter()
        .filter(|w| w.resets_at.is_some() && current_quota(Some(w), current_ms))
        .collect()
}

fn windows_match_same_account(raw: &Account, identified: &Account, current_ms: f64) -> bool {
    if raw.service != identified.service {
        return false;
    }
    const RESET_TOLERANCE_SECS: f64 = 180.0;
    const USAGE_TOLERANCE: f64 = 3.0;
    let left = dated_windows(raw, current_ms);
    let right = dated_windows(identified, current_ms);
    if left.is_empty() || right.is_empty() {
        return false;
    }
    let weekly_left: Vec<&&Quota> = left.iter().filter(|w| w.minutes == Some(10080)).collect();
    let weekly_right: Vec<&&Quota> = right.iter().filter(|w| w.minutes == Some(10080)).collect();
    let pairs_source: Vec<&Quota> = if !weekly_left.is_empty() && !weekly_right.is_empty() {
        weekly_left.into_iter().copied().collect()
    } else {
        left
    };
    let mut matched = 0usize;
    for w in &pairs_source {
        let same_slot: Vec<&&Quota> = right
            .iter()
            .filter(|o| o.minutes == w.minutes && o.label == w.label)
            .collect();
        if same_slot.is_empty() {
            continue;
        }
        let fits = same_slot.iter().any(|o| {
            let (Some(ra), Some(rb)) = (w.resets_at, o.resets_at) else {
                return false;
            };
            (ra - rb).abs() <= RESET_TOLERANCE_SECS && (w.remaining - o.remaining).abs() <= USAGE_TOLERANCE
        });
        if !fits {
            return false;
        }
        matched += 1;
    }
    matched > 0
}

fn is_raw_canonical_key(key: &str) -> bool {
    key.starts_with("claude:raw:")
        || key.starts_with("codex:raw:")
        || key.starts_with("agy:raw:")
        || (key.starts_with("plugin:") && key.contains(":raw:"))
}

pub fn deduplicate_accounts(devices: &[Device], current_ms: f64) -> Vec<Account> {
    let key_map = resolved_account_keys(devices);
    let mut groups: BTreeMap<String, Vec<(&str, &Account)>> = BTreeMap::new();
    for dev in devices {
        if !dev.online || !dev.remote_control_enabled {
            continue;
        }
        for acc in &dev.accounts {
            if let Some(canonical) = key_map.get(&(dev.device_id.clone(), acc.id.clone())) {
                groups
                    .entry(canonical.clone())
                    .or_default()
                    .push((dev.device_id.as_str(), acc));
            }
        }
    }

    let raw_keys: Vec<String> = groups
        .keys()
        .filter(|k| is_raw_canonical_key(k))
        .cloned()
        .collect();
    let identified_keys: Vec<String> = groups
        .keys()
        .filter(|k| !is_raw_canonical_key(k))
        .cloned()
        .collect();
    for raw_key in raw_keys {
        let Some(raw_items) = groups.get(&raw_key) else {
            continue;
        };
        let Some((_, sample)) = raw_items.first() else {
            continue;
        };
        let matches: Vec<&String> = identified_keys
            .iter()
            .filter(|id_key| {
                groups
                    .get(*id_key)
                    .is_some_and(|items| items.iter().any(|(_, cand)| windows_match_same_account(sample, cand, current_ms)))
            })
            .collect();
        if matches.len() == 1 {
            let target_key = matches[0].clone();
            if let Some(moved) = groups.remove(&raw_key) {
                groups.entry(target_key).or_default().extend(moved);
            }
        }
    }

    let mut merged: Vec<Account> = Vec::with_capacity(groups.len());
    for (canonical, mut items) in groups {
        items.sort_by(|(dev_a, a), (dev_b, b)| {
            account_rank_tuple(b, current_ms)
                .cmp(&account_rank_tuple(a, current_ms))
                .then_with(|| dev_a.cmp(dev_b))
                .then_with(|| a.provider_id.cmp(&b.provider_id))
        });
        let Some((_, best)) = items.first() else {
            continue;
        };
        let mut winner = (*best).clone();
        winner.id = canonical;
        for (_, candidate) in items.iter().skip(1) {
            if winner.identity.is_none() && candidate.identity.is_some() {
                winner.identity = candidate.identity.clone();
            }
            if winner.plan.is_empty() && !candidate.plan.is_empty() {
                winner.plan = candidate.plan.clone();
            }
            if winner.account_key.is_none() && candidate.account_key.is_some() {
                winner.account_key = candidate.account_key.clone();
            }
            if winner.pool_account_id.is_none() && candidate.pool_account_id.is_some() {
                winner.pool_account_id = candidate.pool_account_id.clone();
            }
        }
        merged.push(winner);
    }

    merged.sort_by(|a, b| {
        let rank = |s: ServiceKind| match s {
            ServiceKind::Claude => 0u8,
            ServiceKind::Antigravity => 1u8,
            ServiceKind::ChatGPT => 2u8,
            ServiceKind::Plugin => 3u8,
        };
        rank(a.service)
            .cmp(&rank(b.service))
            .then_with(|| {
                let id_a = a.identity.as_deref().unwrap_or("").to_lowercase();
                let id_b = b.identity.as_deref().unwrap_or("").to_lowercase();
                id_a.cmp(&id_b)
            })
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.id.cmp(&b.id))
    });
    merged
}

fn order_entry(account: &Account) -> AccountOrderEntry {
    let alias = account
        .identity
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|email| format!("{:?}:{}", account.service, email.to_lowercase()));
    AccountOrderEntry { id: account.id.clone(), alias }
}

fn saved_positions(accounts: &[Account], order: &[AccountOrderEntry]) -> HashMap<String, usize> {
    let mut positions: HashMap<String, usize> = HashMap::new();
    let mut taken: HashSet<usize> = HashSet::new();
    for account in accounts {
        if let Some(index) = order.iter().position(|entry| entry.id == account.id) {
            positions.insert(account.id.clone(), index);
            taken.insert(index);
        }
    }
    for account in accounts {
        if positions.contains_key(&account.id) {
            continue;
        }
        let Some(alias) = order_entry(account).alias else {
            continue;
        };
        let found = order
            .iter()
            .enumerate()
            .position(|(i, entry)| entry.alias.as_deref() == Some(alias.as_str()) && !taken.contains(&i));
        if let Some(index) = found {
            positions.insert(account.id.clone(), index);
            taken.insert(index);
        }
    }
    positions
}

pub fn apply_account_order(mut accounts: Vec<Account>, order: &[AccountOrderEntry]) -> Vec<Account> {
    let positions = saved_positions(&accounts, order);
    accounts.sort_by_key(|a| positions.get(&a.id).copied().unwrap_or(order.len()));
    accounts
}

pub fn merge_account_order(
    accounts: &[Account],
    requested: &[String],
    previous: &[AccountOrderEntry],
) -> Vec<AccountOrderEntry> {
    let mut next: Vec<AccountOrderEntry> = Vec::with_capacity(accounts.len());
    let ids = requested.iter().chain(accounts.iter().map(|a| &a.id));
    for id in ids {
        if next.iter().any(|entry| &entry.id == id) {
            continue;
        }
        if let Some(account) = accounts.iter().find(|a| &a.id == id) {
            next.push(order_entry(account));
        }
    }
    let visible: HashMap<usize, String> =
        saved_positions(accounts, previous).into_iter().map(|(id, index)| (index, id)).collect();
    let mut anchor: Option<String> = None;
    for (index, entry) in previous.iter().enumerate() {
        if let Some(id) = visible.get(&index) {
            anchor = Some(id.clone());
            continue;
        }
        let at = anchor
            .as_ref()
            .and_then(|id| next.iter().position(|item| &item.id == id))
            .map_or(0, |i| i + 1);
        next.insert(at, entry.clone());
        anchor = Some(entry.id.clone());
    }
    next.truncate(MAX_ACCOUNT_ORDER);
    next
}

pub fn keep_last_readings(previous: &[Account], next: Vec<Account>) -> Vec<Account> {
    let differs = |a: &Option<String>, b: &Option<String>| match (a, b) {
        (Some(a), Some(b)) => a.trim().to_lowercase() != b.trim().to_lowercase(),
        _ => false,
    };
    next.into_iter()
        .map(|mut account| {
            let Some(last) = previous.iter().find(|p| p.id == account.id) else {
                return account;
            };
            if last.windows.is_empty()
                || last.failed
                || !account.windows.is_empty()
                || account.error.as_deref() == Some(SIGNED_OUT_ERROR)
                || differs(&last.identity, &account.identity)
                || differs(&last.account_key, &account.account_key)
            {
                return account;
            }
            account.windows = last.windows.clone();
            account.updated_at = last.updated_at;
            account.failed = false;
            account.error = Some(STALE_READING_ERROR.to_string());
            account.identity = account.identity.or_else(|| last.identity.clone());
            account.account_key = account.account_key.or_else(|| last.account_key.clone());
            if account.plan.is_empty() {
                account.plan = last.plan.clone();
            }
            account
        })
        .collect()
}

pub fn demo_snapshot() -> Snapshot {
    let now = now_ms();
    let reset = |hours: f64| now / 1000.0 + hours * 3600.0;
    let claude = Account {
        id: "anthropic".to_string(),
        provider_id: "anthropic".to_string(),
        pool_account_id: Some("default".to_string()),
        account_key: None,
        name: "Claude".to_string(),
        service: ServiceKind::Claude,
        plan: "Max 20×".to_string(),
        updated_at: Some(now),
        failed: false,
        error: None,
        identity: Some("work@example.com".to_string()),
        cached: false,
        windows: vec![
            Quota {
                minutes: Some(300),
                remaining: 100.0,
                resets_at: None,
                label: None,
            },
            Quota {
                minutes: Some(10080),
                remaining: 68.0,
                resets_at: Some(reset(51.0)),
                label: None,
            },
            Quota {
                minutes: Some(10080),
                remaining: 84.0,
                resets_at: Some(reset(51.0)),
                label: Some("Sonnet".to_string()),
            },
        ],
    };
    let agy = Account {
        id: "antigravity:default".into(),
        provider_id: "antigravity".into(),
        pool_account_id: Some("default".into()),
        account_key: None,
        name: "Antigravity".into(),
        service: ServiceKind::Antigravity,
        plan: "AI Ultra".into(),
        updated_at: Some(now),
        failed: false,
        error: None,
        identity: Some("victor@gmail.com".into()),
        cached: false,
        windows: [
            ("Gemini Models", 300, 99.0, 4.4),
            ("Gemini Models", 10080, 58.0, 114.0),
            ("Claude and GPT models", 300, 100.0, 0.0),
            ("Claude and GPT models", 10080, 50.0, 153.0),
        ]
        .into_iter()
        .map(|(group, minutes, remaining, hours)| Quota {
            minutes: Some(minutes),
            remaining,
            resets_at: if hours > 0.0 { Some(reset(hours)) } else { None },
            label: Some(group.into()),
        })
        .collect(),
    };
    let codex = Account {
        id: "openai".to_string(),
        provider_id: "openai".to_string(),
        pool_account_id: Some("default".to_string()),
        account_key: codex_account_display_key("personal@example.com", "ws-demo"),
        name: "Codex".to_string(),
        service: ServiceKind::ChatGPT,
        plan: "Pro".to_string(),
        updated_at: Some(now),
        failed: false,
        error: None,
        identity: Some("personal@example.com".to_string()),
        cached: false,
        windows: vec![
            Quota {
                minutes: Some(300),
                remaining: 26.0,
                resets_at: Some(reset(3.1)),
                label: None,
            },
            Quota {
                minutes: Some(10080),
                remaining: 76.0,
                resets_at: Some(reset(141.0)),
                label: None,
            },
        ],
    };
    let mut snapshot = Snapshot {
        signed_in: true,
        busy: false,
        error: None,
        demo: true,
        login: LoginView::Idle,
        accounts: Vec::new(),
        refreshing_account_ids: Vec::new(),
        updated_at: Some(now),
        selected_device_ids: Vec::new(),
        device_order: Vec::new(),
        disabled_providers: Vec::new(),
        cached_at: None,
        account_order: Vec::new(),
        cached_since: None,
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
                accounts: vec![claude.clone(), agy, codex],
            },
            Device {
                device_id: "demo-studio".to_string(),
                name: "办公室 Mac Studio".to_string(),
                platform: "darwin".to_string(),
                online: true,
                remote_control_enabled: true,
                error: None,
                checked_at: Some(now - 60_000.0),
                providers: Vec::new(),
                accounts: vec![Account {
                    updated_at: Some(now - 60_000.0),
                    ..claude
                }],
            },
        ],
    };
    for device in &mut snapshot.devices {
        let mut entries: Vec<ProviderEntry> = device.accounts.iter().map(ProviderEntry::of).collect();
        attach_account_labels(&mut entries, &device.accounts, &[]);
        device.providers = entries;
    }
    snapshot.accounts = deduplicate_accounts(&snapshot.devices, now);
    snapshot
}
