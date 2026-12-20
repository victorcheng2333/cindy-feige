use crate::auth::{login_sso, AuthApi, AuthApiError, LoginOutcome, OpenUrlFn};
use crate::device_link::{
    DeviceLinkSession, InvokeOutcome, TokenProvider, WsDeviceLinkClient, CAPABILITY_BACKGROUND_LINK_V1,
};
use crate::model::{
    attach_account_labels, empty_account, now_ms, parse_account, parse_devices, parse_pool_members, provider_identity, reads_subscription_pool,
    subscription_providers, Account, Command, LoginChoice, LoginView, ProviderEntry, ServiceKind, Snapshot,
};
use crate::storage::{AuthTokenPair, SavedView, SessionStore};
use futures_util::future::join_all;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{watch, Mutex, Semaphore};

const DEFAULT_ACCOUNT_USAGE_SCOPE: &str = "default-subscription-account";
const SUBSCRIPTION_ACCOUNTS_CHANNEL: &str = "maker:subscription-accounts";
const ANTIGRAVITY_PROVIDER_ID: &str = "antigravity";
const TOKEN_FRESH_MS: f64 = 5.0 * 60.0 * 1000.0;
const MAX_CONCURRENT_DEVICES: usize = 6;

pub type LinkFactory = Box<dyn Fn(TokenProvider) -> Arc<dyn DeviceLinkSession> + Send + Sync>;
pub type PublishFn = Box<dyn Fn(Snapshot) + Send + Sync>;

struct InnerState {
    snapshot: Snapshot,
    tokens: Option<AuthTokenPair>,
    epoch: u64,
    fresh_at_ms: f64,
    pending_login: Option<LoginOutcome>,
    code_sent_to: Option<String>,
    code_after_ms: f64,
    link: Option<Arc<dyn DeviceLinkSession>>,
    sso_cancel: Option<watch::Sender<bool>>,
    action_running: bool,
    logout_running: bool,
    refresh_waiters: Vec<watch::Sender<()>>,
    token_waiters: Vec<watch::Sender<Result<Option<String>, String>>>,
}

pub struct UsageServiceDeps {
    pub device_id: String,
    pub device_link_base_url: String,
    pub store: Arc<dyn SessionStore>,
    pub auth: Arc<dyn AuthApi>,
    pub open_url: OpenUrlFn,
    pub publish: PublishFn,
    pub create_link: Option<LinkFactory>,
}

pub struct UsageService {
    deps: UsageServiceDeps,
    inner: Mutex<InnerState>,
    view_queue: Mutex<()>,
    logout_queue: Mutex<()>,
}

impl UsageService {
    pub fn new(deps: UsageServiceDeps) -> Arc<Self> {
        Arc::new(Self {
            deps,
            inner: Mutex::new(InnerState {
                snapshot: Snapshot::initial(),
                tokens: None,
                epoch: 0,
                fresh_at_ms: 0.0,
                pending_login: None,
                code_sent_to: None,
                code_after_ms: 0.0,
                link: None,
                sso_cancel: None,
                action_running: false,
                logout_running: false,
                refresh_waiters: Vec::new(),
                token_waiters: Vec::new(),
            }),
            view_queue: Mutex::new(()),
            logout_queue: Mutex::new(()),
        })
    }

    pub async fn snapshot(&self) -> Snapshot {
        self.inner.lock().await.snapshot.clone()
    }

    fn emit_snapshot(&self, snapshot: Snapshot) {
        (self.deps.publish)(snapshot);
    }

    pub async fn restore(&self) {
        let loaded = self.deps.store.load().await;
        let snapshot = {
            let mut guard = self.inner.lock().await;
            match loaded {
                Ok(Some(tokens)) => {
                    let owner_id = tokens.membership.id.clone();
                    guard.tokens = Some(tokens);
                    guard.snapshot.signed_in = true;
                    drop(guard);
                    let view = self.deps.store.load_view().await.ok().flatten();
                    let mut guard = self.inner.lock().await;
                    if let Some(v) = view {
                        if v.owner_id == owner_id {
                            guard.snapshot.selected_device_ids = v.device_ids;
                            guard.snapshot.device_order = v.device_order;
                            guard.snapshot.disabled_providers = v.disabled_providers;
                        }
                    }
                    guard.snapshot.clone()
                }
                Ok(None) => {
                    guard.tokens = None;
                    guard.snapshot.signed_in = false;
                    guard.snapshot.clone()
                }
                Err(_) => {
                    guard.snapshot.error =
                        Some("无法恢复登录。请解锁钥匙串后重新打开，或退出登录清除本机记录。".to_string());
                    guard.snapshot.clone()
                }
            }
        };
        self.emit_snapshot(snapshot);
    }

    pub async fn dispose(&self) {
        let mut guard = self.inner.lock().await;
        guard.epoch += 1;
        if let Some(cancel) = guard.sso_cancel.take() {
            let _ = cancel.send(true);
        }
        if let Some(link) = guard.link.take() {
            link.stop();
        }
    }

    async fn check_epoch(&self, epoch: u64) -> Result<(), String> {
        if self.inner.lock().await.epoch != epoch {
            return Err("操作已取消".to_string());
        }
        Ok(())
    }

    pub async fn access_token(self: &Arc<Self>) -> Result<Option<String>, String> {
        let (epoch, refresh_token, mut waiter_rx) = {
            let mut guard = self.inner.lock().await;
            if guard.logout_running {
                return Ok(None);
            }
            let Some(tokens) = guard.tokens.as_ref() else {
                return Ok(None);
            };
            if now_ms() - guard.fresh_at_ms < TOKEN_FRESH_MS && guard.fresh_at_ms > 0.0 {
                return Ok(Some(tokens.access_token.clone()));
            }
            let current_refresh = tokens.refresh_token.clone();
            if !guard.token_waiters.is_empty() {
                let (tx, rx) = watch::channel(Ok(None));
                guard.token_waiters.push(tx);
                (guard.epoch, String::new(), Some(rx))
            } else {
                let (tx, _rx) = watch::channel(Ok(None));
                guard.token_waiters.push(tx);
                (guard.epoch, current_refresh, None)
            }
        };

        if let Some(ref mut rx) = waiter_rx {
            let _ = rx.changed().await;
            return rx.borrow().clone();
        }

        let result = self.refresh_token_once(epoch, &refresh_token).await;
        let waiters = {
            let mut guard = self.inner.lock().await;
            std::mem::take(&mut guard.token_waiters)
        };
        for tx in waiters {
            let _ = tx.send(result.clone());
        }
        result
    }

    async fn refresh_token_once(
        self: &Arc<Self>,
        epoch: u64,
        refresh_token: &str,
    ) -> Result<Option<String>, String> {
        match self.deps.auth.refresh(refresh_token).await {
            Ok(next) => {
                self.check_epoch(epoch).await?;
                self.deps.store.save(Some(next.clone())).await?;
                let mut guard = self.inner.lock().await;
                if guard.epoch != epoch {
                    return Err("操作已取消".to_string());
                }
                let access = next.access_token.clone();
                guard.tokens = Some(next);
                guard.fresh_at_ms = now_ms();
                Ok(Some(access))
            }
            Err(err) => {
                let is_revoked = err.status_code == 401
                    || matches!(err.code.as_str(), "INVALID_REFRESH_TOKEN" | "SESSION_REVOKED");
                let same_epoch = self.inner.lock().await.epoch == epoch;
                if same_epoch && is_revoked {
                    self.logout().await?;
                    let snap = {
                        let mut guard = self.inner.lock().await;
                        guard.snapshot.error = Some("登录已过期，请重新登录".to_string());
                        guard.snapshot.clone()
                    };
                    self.emit_snapshot(snap);
                }
                Err(friendly_auth_error(&err, "刷新失败，请检查网络或远端连接"))
            }
        }
    }

    async fn connect_link(self: &Arc<Self>, epoch: u64) -> Result<Arc<dyn DeviceLinkSession>, String> {
        let link = {
            let mut guard = self.inner.lock().await;
            if guard.epoch != epoch {
                return Err("操作已取消".to_string());
            }
            if let Some(existing) = guard.link.as_ref() {
                existing.clone()
            } else {
                let weak = Arc::downgrade(self);
                let provider: TokenProvider = Arc::new(move || {
                    let weak = weak.clone();
                    Box::pin(async move {
                        let Some(svc) = weak.upgrade() else {
                            return Ok(None);
                        };
                        svc.access_token().await
                    })
                });
                let created: Arc<dyn DeviceLinkSession> = if let Some(factory) = &self.deps.create_link {
                    factory(provider)
                } else {
                    let ws_url = format!(
                        "{}/api/device-link/ws",
                        self.deps
                            .device_link_base_url
                            .trim_end_matches('/')
                            .replacen("https://", "wss://", 1)
                            .replacen("http://", "ws://", 1)
                    );
                    Arc::new(WsDeviceLinkClient::start(ws_url, provider))
                };
                guard.link = Some(created.clone());
                created
            }
        };
        link.wait_until_online(Duration::from_secs(15)).await?;
        self.check_epoch(epoch).await?;
        Ok(link)
    }

    pub async fn refresh(self: &Arc<Self>) {
        let (epoch, mut waiter_rx) = {
            let mut guard = self.inner.lock().await;
            if guard.tokens.is_none() || guard.logout_running {
                return;
            }
            if !guard.refresh_waiters.is_empty() {
                let (tx, rx) = watch::channel(());
                guard.refresh_waiters.push(tx);
                (guard.epoch, Some(rx))
            } else {
                let (tx, _rx) = watch::channel(());
                guard.refresh_waiters.push(tx);
                guard.snapshot.busy = true;
                guard.snapshot.error = None;
                let snap = guard.snapshot.clone();
                drop(guard);
                self.emit_snapshot(snap);
                let epoch = self.inner.lock().await.epoch;
                (epoch, None)
            }
        };

        if let Some(ref mut rx) = waiter_rx {
            let _ = rx.changed().await;
            return;
        }

        let res = self.refresh_now(epoch).await;
        let (maybe_snap, waiters) = {
            let mut guard = self.inner.lock().await;
            let waiters = std::mem::take(&mut guard.refresh_waiters);
            let snap = if guard.epoch == epoch {
                if let Err(err_msg) = res {
                    guard.snapshot.error = Some(friendly_message(&err_msg, "刷新失败，请检查网络或远端连接"));
                }
                guard.snapshot.busy = false;
                Some(guard.snapshot.clone())
            } else {
                None
            };
            (snap, waiters)
        };
        if let Some(snap) = maybe_snap {
            self.emit_snapshot(snap);
        }
        for tx in waiters {
            let _ = tx.send(());
        }
    }

    async fn refresh_now(self: &Arc<Self>, epoch: u64) -> Result<(), String> {
        let Some(token) = self.access_token().await? else {
            return Err("操作已取消".to_string());
        };
        self.check_epoch(epoch).await?;

        let preconnect = {
            let guard = self.inner.lock().await;
            guard.link.is_some()
                || guard
                    .snapshot
                    .devices
                    .iter()
                    .any(|d| d.online && d.remote_control_enabled)
        };
        let (raw_devices_res, preconnected_link) = if preconnect {
            let (raw_res, link_res) = tokio::join!(
                self.deps
                    .auth
                    .list_devices(&self.deps.device_link_base_url, &token),
                self.connect_link(epoch)
            );
            (raw_res, Some(link_res))
        } else {
            (
                self.deps
                    .auth
                    .list_devices(&self.deps.device_link_base_url, &token)
                    .await,
                None,
            )
        };
        let raw_devices = raw_devices_res?;
        let parsed = parse_devices(&raw_devices, &self.deps.device_id)?;

        let targets: Vec<String> = {
            let mut guard = self.inner.lock().await;
            if guard.epoch != epoch {
                return Err("操作已取消".to_string());
            }
            let old: HashMap<String, (Vec<Account>, Vec<ProviderEntry>, Option<f64>)> = guard
                .snapshot
                .devices
                .iter()
                .map(|d| (d.device_id.clone(), (d.accounts.clone(), d.providers.clone(), d.checked_at)))
                .collect();
            let valid_ids: HashSet<&str> = parsed.iter().map(|d| d.device_id.as_str()).collect();
            guard
                .snapshot
                .selected_device_ids
                .retain(|id| valid_ids.contains(id.as_str()));
            guard.snapshot.devices = parsed
                .into_iter()
                .map(|mut d| {
                    if let Some((accounts, providers, checked_at)) = old.get(&d.device_id) {
                        d.accounts = accounts.clone();
                        d.providers = providers.clone();
                        d.checked_at = *checked_at;
                    }
                    d
                })
                .collect();
            let selected: HashSet<&str> = guard
                .snapshot
                .selected_device_ids
                .iter()
                .map(String::as_str)
                .collect();
            let targets = guard
                .snapshot
                .devices
                .iter()
                .filter(|d| {
                    d.online
                        && d.remote_control_enabled
                        && (selected.is_empty() || selected.contains(d.device_id.as_str()))
                })
                .map(|d| d.device_id.clone())
                .collect();
            let snap = guard.snapshot.clone();
            drop(guard);
            self.emit_snapshot(snap);
            targets
        };

        if !targets.is_empty() {
            let link = match preconnected_link {
                Some(res) => res?,
                None => self.connect_link(epoch).await?,
            };
            let semaphore = Arc::new(Semaphore::new(MAX_CONCURRENT_DEVICES));
            let mut handles = Vec::with_capacity(targets.len());
            for device_id in targets {
                let svc = self.clone();
                let link = link.clone();
                let sem = semaphore.clone();
                handles.push(tokio::spawn(async move {
                    let Ok(_permit) = sem.acquire_owned().await else {
                        return;
                    };
                    svc.read_single_device_quota(epoch, link, &device_id).await;
                }));
            }
            for result in join_all(handles).await {
                let _ = result;
            }
        }

        let mut guard = self.inner.lock().await;
        if guard.epoch != epoch {
            return Err("操作已取消".to_string());
        }
        guard.snapshot.updated_at = Some(now_ms());
        Ok(())
    }

    async fn read_single_device_quota(
        self: &Arc<Self>,
        epoch: u64,
        link: Arc<dyn DeviceLinkSession>,
        device_id: &str,
    ) {
        #[derive(Clone)]
        struct InvokeReadErr {
            code: Option<String>,
            message: String,
        }

        let outcome: Result<(Vec<Account>, bool, Vec<ProviderEntry>, bool), String> = async {
            self.check_epoch(epoch).await?;
            let disabled: HashSet<String> =
                self.inner.lock().await.snapshot.disabled_providers.iter().cloned().collect();
            let agy_enabled = !disabled.contains(ANTIGRAVITY_PROVIDER_ID);
            let ensure_background_link = |force_reopen: bool| {
                let svc = self.clone();
                let link = link.clone();
                let target = device_id.to_string();
                async move {
                    svc.check_epoch(epoch).await?;
                    if force_reopen {
                        link.close_link(&target, "user");
                    }
                    let accepted = link.open_link(&target, Duration::from_secs(15)).await?;
                    svc.check_epoch(epoch).await?;
                    if !accepted
                        .capabilities
                        .iter()
                        .any(|c| c == CAPABILITY_BACKGROUND_LINK_V1)
                    {
                        link.close_link(&target, "user");
                        return Err("请更新这台电脑上的 Cindy，以支持后台读取".to_string());
                    }
                    Ok(())
                }
            };
            ensure_background_link(false).await?;

            let invoke_read = |channel: &'static str, args: Vec<Value>| {
                let svc = self.clone();
                let link = link.clone();
                let target = device_id.to_string();
                async move {
                    svc.check_epoch(epoch).await.map_err(|message| InvokeReadErr {
                        code: None,
                        message,
                    })?;
                    let res = link
                        .invoke(&target, channel, args, Duration::from_secs(15))
                        .await
                        .map_err(|message| InvokeReadErr {
                            code: None,
                            message,
                        })?;
                    svc.check_epoch(epoch).await.map_err(|message| InvokeReadErr {
                        code: None,
                        message,
                    })?;
                    match res {
                        InvokeOutcome::Ok(val) => Ok(val),
                        InvokeOutcome::Err { code, .. } => Err(InvokeReadErr {
                            code: Some(code),
                            message: "电脑未返回额度，请检查远程权限和版本".to_string(),
                        }),
                    }
                }
            };

            let raw_providers = match invoke_read("maker:provider:list", Vec::new()).await {
                Ok(val) => val,
                Err(err) if is_retryable_link_error(err.code.as_deref(), &err.message) => {
                    ensure_background_link(true).await?;
                    invoke_read("maker:provider:list", Vec::new())
                        .await
                        .map_err(|e| e.message)?
                }
                Err(err) => return Err(err.message),
            };
            let providers = subscription_providers(&raw_providers)?;
            let entries: Vec<ProviderEntry> =
                providers.iter().map(|p| ProviderEntry::of(&empty_account(p))).collect();
            let providers: Vec<_> = providers
                .into_iter()
                .filter(|p| !disabled.contains(&empty_account(p).provider_id))
                .collect();

            let agy = Map::from_iter([("id".to_string(), json!(ANTIGRAVITY_PROVIDER_ID))]);
            let agy_base = empty_account(&agy);
            let agy_task = async {
                if !agy_enabled {
                    return (None, None, None);
                }
                let agy_members = match invoke_read(
                    SUBSCRIPTION_ACCOUNTS_CHANNEL,
                    vec![json!({ "action": "read", "providerId": ANTIGRAVITY_PROVIDER_ID })],
                )
                .await
                {
                    Ok(pool) => parse_pool_members(&agy, &pool, now_ms()),
                    Err(_) => None,
                };
                let (agy_pool, agy_single) = split_pool(agy_members);
                if agy_pool.is_some() {
                    return (agy_pool, None, None);
                }
                if let Some(ready_single) = ready_single_pool_account(&agy_base, agy_single.as_ref()) {
                    return (Some(vec![ready_single]), None, None);
                }
                let legacy = invoke_read("maker:usage:antigravity-subscription", Vec::new()).await;
                (None, agy_single, Some(legacy))
            };

            let mut accounts = Vec::with_capacity(providers.len() + 1);
            let mut tasks: Vec<Pin<Box<dyn Future<Output = Vec<Account>> + Send + '_>>> =
                Vec::with_capacity(providers.len());

            for p in providers {
                let base = empty_account(&p);
                let pool_read = reads_subscription_pool(&p).then(|| invoke_read(
                    SUBSCRIPTION_ACCOUNTS_CHANNEL,
                    vec![json!({ "action": "read", "providerId": base.id })],
                ));
                let builtin = match base.service {
                    ServiceKind::Claude => "anthropic",
                    ServiceKind::ChatGPT => "openai",
                    ServiceKind::Antigravity => unreachable!(),
                };
                let args = if base.id != builtin {
                    vec![json!(base.id)]
                } else if base.service == ServiceKind::Claude {
                    vec![json!(base.id), json!(false), json!(DEFAULT_ACCOUNT_USAGE_SCOPE)]
                } else {
                    vec![json!(base.id), json!(DEFAULT_ACCOUNT_USAGE_SCOPE)]
                };
                let channel = match base.service {
                    ServiceKind::Claude => "maker:usage:claude-subscription",
                    ServiceKind::ChatGPT => "maker:usage:codex-rate-limits",
                    ServiceKind::Antigravity => unreachable!(),
                };
                let fut = invoke_read(channel, args);
                tasks.push(Box::pin(async move {
                    let mut single = None;
                    if let Some(pool_read) = pool_read {
                        let (members, one) = split_pool(pool_read.await.ok()
                            .and_then(|pool| parse_pool_members(&p, &pool, now_ms())));
                        if let Some(members) = members {
                            return members;
                        }
                        if let Some(mut ready_single) = ready_single_pool_account(&base, one.as_ref()) {
                            if ready_single.identity.is_none() {
                                ready_single.identity = provider_identity(&p);
                            }
                            return vec![ready_single];
                        }
                        single = one;
                    }
                    let account = match fut.await {
                        Ok(payload) => parse_account(&p, &payload, now_ms()).unwrap_or(Account {
                            failed: true,
                            ..base
                        }),
                        Err(_) => Account {
                            failed: true,
                            ..base
                        },
                    };
                    let mut account = with_pool_details(account, single);
                    if account.identity.is_none() {
                        account.identity = provider_identity(&p);
                    }
                    vec![account]
                }));
            }

            let (provider_groups, (agy_pool, agy_single, antigravity_read)) =
                tokio::join!(join_all(tasks), agy_task);
            for group in provider_groups {
                accounts.extend(group);
            }
            let mut agy_refresh_failed = false;
            if let Some(members) = agy_pool {
                agy_refresh_failed = members.iter().all(|account| account.failed);
                accounts.extend(members);
            } else if let Some(antigravity_read) = antigravity_read {
                agy_refresh_failed = antigravity_read.as_ref().err()
                    .is_some_and(|err| err.code.as_deref() != Some("CHANNEL_NOT_ALLOWED"));
                if let Ok(payload) = antigravity_read {
                    if payload.get("providerId").and_then(Value::as_str) == Some("antigravity") &&
                        payload.get("connected").and_then(Value::as_bool) == Some(true) {
                        if let Ok(account) = parse_account(&agy, &payload, now_ms()) {
                            agy_refresh_failed = account.failed;
                            accounts.push(with_pool_details(account, agy_single));
                        }
                    }
                }
            }
            self.check_epoch(epoch).await?;
            accounts.sort_by_key(|a| match a.service {
                ServiceKind::Claude => 0,
                ServiceKind::ChatGPT => 1,
                ServiceKind::Antigravity => 2,
            });
            Ok((accounts, agy_refresh_failed, entries, agy_enabled))
        }
        .await;

        let maybe_snap = {
            let mut guard = self.inner.lock().await;
            if guard.epoch != epoch {
                return;
            }
            let disabled_now: HashSet<String> = guard.snapshot.disabled_providers.iter().cloned().collect();
            if let Some(dev) = guard
                .snapshot
                .devices
                .iter_mut()
                .find(|d| d.device_id == device_id)
            {
                match outcome {
                    Ok((mut accounts, agy_refresh_failed, mut entries, agy_enabled)) => {
                        if agy_refresh_failed {
                            let previous: Vec<Account> = dev.accounts.iter().filter(|a| {
                                a.service == ServiceKind::Antigravity && !a.failed && !a.windows.is_empty()
                            }).cloned().collect();
                            if !previous.is_empty() {
                                accounts.retain(|a| a.service != ServiceKind::Antigravity);
                                for mut stale in previous {
                                    stale.error = Some("本次刷新失败，显示上次读取的额度。".to_string());
                                    accounts.push(stale);
                                }
                            }
                        }
                        let had_agy = dev.providers.iter().any(|p| p.id == ANTIGRAVITY_PROVIDER_ID);
                        let has_agy = accounts.iter().any(|a| a.service == ServiceKind::Antigravity);
                        if has_agy || (!agy_enabled && had_agy) {
                            entries.push(ProviderEntry {
                                id: ANTIGRAVITY_PROVIDER_ID.to_string(),
                                name: "Agy".to_string(),
                                service: ServiceKind::Antigravity,
                                accounts: Vec::new(),
                            });
                        }
                        accounts.retain(|a| !disabled_now.contains(&a.provider_id));
                        attach_account_labels(&mut entries, &accounts, &dev.providers);
                        dev.accounts = accounts;
                        dev.providers = entries;
                        dev.checked_at = Some(now_ms());
                        dev.error = None;
                    }
                    Err(msg) => {
                        dev.error = Some(if msg == "请更新这台电脑上的 Cindy，以支持后台读取" {
                            msg
                        } else {
                            "暂时读不到这台电脑的额度".to_string()
                        });
                    }
                }
            }
            Some(guard.snapshot.clone())
        };
        if let Some(snap) = maybe_snap {
            self.emit_snapshot(snap);
        }
    }

    pub async fn logout(&self) -> Result<(), String> {
        let _logout_guard = self.logout_queue.lock().await;
        {
            let mut guard = self.inner.lock().await;
            guard.logout_running = true;
            guard.epoch += 1;
            if let Some(cancel) = guard.sso_cancel.take() {
                let _ = cancel.send(true);
            }
            if let Some(link) = guard.link.take() {
                link.stop();
            }
            guard.action_running = false;
            guard.pending_login = None;
            guard.code_sent_to = None;
            guard.snapshot.devices.clear();
            guard.snapshot.updated_at = None;
        }

        let save_res = self.deps.store.save(None).await;
        let mut guard = self.inner.lock().await;
        guard.logout_running = false;
        if let Err(e) = save_res {
            return Err(e);
        }
        guard.tokens = None;
        guard.fresh_at_ms = 0.0;
        guard.snapshot = Snapshot::initial();
        let snap = guard.snapshot.clone();
        drop(guard);
        self.emit_snapshot(snap);
        Ok(())
    }

    async fn accept_login_outcome(&self, outcome: LoginOutcome, epoch: u64) -> Result<(), String> {
        self.check_epoch(epoch).await?;
        match outcome {
            LoginOutcome::Ok(tokens) => {
                self.deps.store.save(Some(tokens.clone())).await?;
                let mut guard = self.inner.lock().await;
                if guard.epoch != epoch {
                    return Err("操作已取消".to_string());
                }
                guard.tokens = Some(tokens);
                guard.fresh_at_ms = now_ms();
                guard.pending_login = None;
                guard.code_sent_to = None;
                guard.snapshot.signed_in = true;
                guard.snapshot.login = LoginView::Idle;
                Ok(())
            }
            LoginOutcome::SelectAccount { ref accounts, .. } => {
                let choices = accounts
                    .iter()
                    .map(|a| LoginChoice {
                        id: a.id.clone(),
                        name: if a.display_name.is_empty() {
                            a.id.clone()
                        } else {
                            a.display_name.clone()
                        },
                    })
                    .collect();
                let mut guard = self.inner.lock().await;
                if guard.epoch != epoch {
                    return Err("操作已取消".to_string());
                }
                guard.pending_login = Some(outcome);
                guard.snapshot.login = LoginView::Accounts { choices };
                Ok(())
            }
            LoginOutcome::SsoVerificationRequired { ref target_masked, .. } => {
                let target = target_masked.clone();
                let mut guard = self.inner.lock().await;
                if guard.epoch != epoch {
                    return Err("操作已取消".to_string());
                }
                guard.pending_login = Some(outcome);
                guard.snapshot.login = LoginView::Verification { target };
                Ok(())
            }
            LoginOutcome::BindingRequired => {
                Err("此账号需要绑定手机号或邮箱，请先在 Cindy 完成绑定".to_string())
            }
        }
    }

    async fn run_sso_flow(&self, connection_id: &str, epoch: u64) -> Result<(), String> {
        let cancel_rx = {
            let mut guard = self.inner.lock().await;
            if guard.epoch != epoch {
                return Err("操作已取消".to_string());
            }
            let (tx, rx) = watch::channel(false);
            guard.sso_cancel = Some(tx);
            guard.snapshot.login = LoginView::Browser;
            let snap = guard.snapshot.clone();
            drop(guard);
            self.emit_snapshot(snap);
            rx
        };
        let outcome = login_sso(self.deps.auth.as_ref(), connection_id, cancel_rx, &self.deps.open_url).await?;
        self.accept_login_outcome(outcome, epoch).await
    }

    pub async fn command(self: &Arc<Self>, cmd: Command) -> Snapshot {
        if cmd == Command::State {
            return self.snapshot().await;
        }
        if self.inner.lock().await.logout_running && cmd != Command::Logout {
            return self.snapshot().await;
        }
        if matches!(cmd, Command::Cancel | Command::Logout) {
            let signed_in = self.inner.lock().await.snapshot.signed_in;
            if cmd == Command::Logout || !signed_in {
                if self.logout().await.is_err() {
                    let snap = {
                        let mut guard = self.inner.lock().await;
                        guard.snapshot.error =
                            Some("无法清除本机登录记录，请重试退出登录".to_string());
                        guard.snapshot.busy = false;
                        guard.snapshot.clone()
                    };
                    self.emit_snapshot(snap);
                }
            }
            return self.snapshot().await;
        }
        if cmd == Command::Refresh {
            self.refresh().await;
            return self.snapshot().await;
        }
        if let Command::SelectDevices { ref device_ids } | Command::ReorderDevices { ref device_ids } = cmd {
            let is_select = matches!(cmd, Command::SelectDevices { .. });
            let requested = dedup_preserve_order(device_ids);
            let _view_lock = self.view_queue.lock().await;
            let (owner_id, epoch, next_view) = {
                let guard = self.inner.lock().await;
                let Some(tokens) = guard.tokens.as_ref() else {
                    return guard.snapshot.clone();
                };
                let known: HashSet<&str> = guard
                    .snapshot
                    .devices
                    .iter()
                    .map(|d| d.device_id.as_str())
                    .collect();
                if !requested.iter().all(|id| known.contains(id.as_str())) {
                    return guard.snapshot.clone();
                }
                let next_selected = if is_select {
                    requested.clone()
                } else {
                    guard.snapshot.selected_device_ids.clone()
                };
                let next_order = if is_select {
                    guard.snapshot.device_order.clone()
                } else {
                    requested.clone()
                };
                let owner_id = tokens.membership.id.clone();
                (
                    owner_id.clone(),
                    guard.epoch,
                    SavedView {
                        owner_id,
                        device_ids: next_selected,
                        device_order: next_order,
                        disabled_providers: guard.snapshot.disabled_providers.clone(),
                    },
                )
            };
            let save_res = self.deps.store.save_view(next_view.clone()).await;
            let (maybe_snap, should_refresh) = {
                let mut guard = self.inner.lock().await;
                if guard.epoch == epoch {
                    match save_res {
                        Ok(()) => {
                            let live_ids: HashSet<String> = guard
                                .snapshot
                                .devices
                                .iter()
                                .map(|d| d.device_id.clone())
                                .collect();
                            let candidate_selected = if is_select {
                                next_view.device_ids
                            } else {
                                guard.snapshot.selected_device_ids.clone()
                            };
                            guard.snapshot.selected_device_ids = candidate_selected
                                .into_iter()
                                .filter(|id| live_ids.contains(id))
                                .collect();
                            guard.snapshot.device_order = next_view.device_order;
                            guard.snapshot.error = None;
                            let needs_read = is_select && {
                                let selected: HashSet<&str> = guard
                                    .snapshot
                                    .selected_device_ids
                                    .iter()
                                    .map(String::as_str)
                                    .collect();
                                guard.snapshot.devices.iter().any(|d| {
                                    d.online
                                        && d.remote_control_enabled
                                        && d.checked_at.is_none()
                                        && (selected.is_empty()
                                            || selected.contains(d.device_id.as_str()))
                                })
                            };
                            (Some(guard.snapshot.clone()), needs_read)
                        }
                        Err(_) => {
                            guard.snapshot.error =
                                Some("无法保存电脑选择或顺序，请重试".to_string());
                            (Some(guard.snapshot.clone()), false)
                        }
                    }
                } else {
                    (None, false)
                }
            };
            let _ = owner_id;
            if let Some(snap) = maybe_snap {
                self.emit_snapshot(snap);
            }
            if should_refresh {
                let svc = self.clone();
                tokio::spawn(async move {
                    svc.refresh().await;
                });
            }
            return self.snapshot().await;
        }
        if let Command::SetProviderEnabled { provider_id, enabled } = cmd {
            return self.set_provider_enabled(provider_id, enabled).await;
        }

        let epoch = {
            let mut guard = self.inner.lock().await;
            if guard.action_running || guard.snapshot.signed_in {
                return guard.snapshot.clone();
            }
            guard.action_running = true;
            guard.snapshot.busy = true;
            guard.snapshot.error = None;
            let epoch = guard.epoch;
            let snap = guard.snapshot.clone();
            drop(guard);
            self.emit_snapshot(snap);
            epoch
        };

        let action_res: Result<(), String> = async {
            match cmd {
                Command::Sso { org } => {
                    let discovery = self
                        .deps
                        .auth
                        .discover_sso_org(org.trim())
                        .await
                        .map_err(|e| friendly_auth_error(&e, "登录未完成，请检查网络或登录信息"))?;
                    self.check_epoch(epoch).await?;
                    if discovery.connections.len() == 1 {
                        self.run_sso_flow(&discovery.connections[0].connection_id, epoch)
                            .await?;
                    } else {
                        let choices = discovery
                            .connections
                            .into_iter()
                            .map(|c| LoginChoice {
                                id: c.connection_id,
                                name: c.connection_name,
                            })
                            .collect();
                        let mut guard = self.inner.lock().await;
                        if guard.epoch == epoch {
                            guard.snapshot.login = LoginView::Connections { choices };
                        }
                    }
                }
                Command::Connection { id } => {
                    let valid = {
                        let guard = self.inner.lock().await;
                        match &guard.snapshot.login {
                            LoginView::Connections { choices } => choices.iter().any(|c| c.id == id),
                            _ => false,
                        }
                    };
                    if valid {
                        self.run_sso_flow(&id, epoch).await?;
                    }
                }
                Command::Account { id } => {
                    let ticket = {
                        let guard = self.inner.lock().await;
                        match &guard.pending_login {
                            Some(LoginOutcome::SelectAccount {
                                login_ticket,
                                accounts,
                            }) if accounts.iter().any(|a| a.id == id) => Some(login_ticket.clone()),
                            Some(LoginOutcome::SelectAccount { .. }) => {
                                return Err("无效账号".to_string());
                            }
                            _ => None,
                        }
                    };
                    if let Some(login_ticket) = ticket {
                        let outcome = self
                            .deps
                            .auth
                            .select_account(&login_ticket, &id)
                            .await
                            .map_err(|e| friendly_auth_error(&e, "登录未完成，请检查网络或登录信息"))?;
                        self.accept_login_outcome(outcome, epoch).await?;
                    }
                }
                Command::SsoSendCode => {
                    let ticket = {
                        let guard = self.inner.lock().await;
                        if now_ms() < guard.code_after_ms {
                            return Err("请稍后再获取验证码".to_string());
                        }
                        match &guard.pending_login {
                            Some(LoginOutcome::SsoVerificationRequired {
                                verification_ticket,
                                ..
                            }) => Some(verification_ticket.clone()),
                            _ => None,
                        }
                    };
                    if let Some(t) = ticket {
                        self.deps
                            .auth
                            .request_sso_verification_code(&t)
                            .await
                            .map_err(|e| friendly_auth_error(&e, "登录未完成，请检查网络或登录信息"))?;
                        let mut guard = self.inner.lock().await;
                        if guard.epoch == epoch {
                            guard.code_after_ms = now_ms() + 60_000.0;
                        }
                    }
                }
                Command::SsoVerify { code } => {
                    let ticket = {
                        let guard = self.inner.lock().await;
                        match &guard.pending_login {
                            Some(LoginOutcome::SsoVerificationRequired {
                                verification_ticket,
                                ..
                            }) => Some(verification_ticket.clone()),
                            _ => None,
                        }
                    };
                    if let Some(t) = ticket {
                        let outcome = self
                            .deps
                            .auth
                            .verify_sso_verification(&t, code.trim())
                            .await
                            .map_err(|e| friendly_auth_error(&e, "登录未完成，请检查网络或登录信息"))?;
                        self.accept_login_outcome(outcome, epoch).await?;
                    }
                }
                Command::SendCode { identifier } => {
                    {
                        let guard = self.inner.lock().await;
                        if now_ms() < guard.code_after_ms {
                            return Err("请稍后再获取验证码".to_string());
                        }
                    }
                    let id = identifier.trim().to_string();
                    let kind = if id.contains('@') { "email" } else { "phone" };
                    self.deps
                        .auth
                        .request_code(kind, &id)
                        .await
                        .map_err(|e| friendly_auth_error(&e, "登录未完成，请检查网络或登录信息"))?;
                    let mut guard = self.inner.lock().await;
                    if guard.epoch == epoch {
                        guard.code_sent_to = Some(id);
                        guard.code_after_ms = now_ms() + 60_000.0;
                    }
                }
                Command::VerifyCode { identifier, code } => {
                    let id = identifier.trim().to_string();
                    let matches_sent = {
                        let guard = self.inner.lock().await;
                        guard.code_sent_to.as_deref() == Some(id.as_str())
                    };
                    if !matches_sent {
                        return Err("请先获取验证码".to_string());
                    }
                    let kind = if id.contains('@') { "email" } else { "phone" };
                    let outcome = self
                        .deps
                        .auth
                        .verify_code(kind, &id, code.trim())
                        .await
                        .map_err(|e| friendly_auth_error(&e, "登录未完成，请检查网络或登录信息"))?;
                    self.accept_login_outcome(outcome, epoch).await?;
                }
                _ => {}
            }
            Ok(())
        }
        .await;

        let (maybe_snap, trigger_refresh) = {
            let mut guard = self.inner.lock().await;
            guard.action_running = false;
            if guard.epoch == epoch {
                if let Err(err_msg) = action_res {
                    guard.snapshot.error =
                        Some(friendly_message(&err_msg, "登录未完成，请检查网络或登录信息"));
                    if guard.snapshot.login == LoginView::Browser {
                        guard.snapshot.login = LoginView::Idle;
                    }
                }
                guard.snapshot.busy = false;
                let signed_in = guard.snapshot.signed_in;
                (Some(guard.snapshot.clone()), signed_in)
            } else {
                (None, false)
            }
        };
        if let Some(snap) = maybe_snap {
            self.emit_snapshot(snap);
        }
        if trigger_refresh {
            let svc = self.clone();
            tokio::spawn(async move {
                svc.refresh().await;
            });
        }
        self.snapshot().await
    }

    async fn set_provider_enabled(self: &Arc<Self>, provider_id: String, enabled: bool) -> Snapshot {
        let _view_lock = self.view_queue.lock().await;
        let (epoch, next_view) = {
            let guard = self.inner.lock().await;
            let Some(tokens) = guard.tokens.as_ref() else {
                return guard.snapshot.clone();
            };
            let mut disabled = guard.snapshot.disabled_providers.clone();
            let currently_disabled = disabled.contains(&provider_id);
            if enabled != currently_disabled {
                return guard.snapshot.clone();
            }
            if enabled {
                disabled.retain(|id| id != &provider_id);
            } else {
                let known: HashSet<&str> = guard
                    .snapshot
                    .devices
                    .iter()
                    .flat_map(|d| d.providers.iter().map(|p| p.id.as_str()))
                    .collect();
                if !known.contains(provider_id.as_str()) {
                    return guard.snapshot.clone();
                }
                let still_enabled = known
                    .iter()
                    .any(|id| *id != provider_id && !disabled.iter().any(|d| d == id));
                if !still_enabled {
                    return guard.snapshot.clone();
                }
                disabled.push(provider_id.clone());
            }
            (
                guard.epoch,
                SavedView {
                    owner_id: tokens.membership.id.clone(),
                    device_ids: guard.snapshot.selected_device_ids.clone(),
                    device_order: guard.snapshot.device_order.clone(),
                    disabled_providers: disabled,
                },
            )
        };
        let save_res = self.deps.store.save_view(next_view.clone()).await;
        let maybe_snap = {
            let mut guard = self.inner.lock().await;
            if guard.epoch != epoch {
                None
            } else if save_res.is_err() {
                guard.snapshot.error = Some("无法保存供应商开关，请重试".to_string());
                Some(guard.snapshot.clone())
            } else {
                guard.snapshot.disabled_providers = next_view.disabled_providers;
                if !enabled {
                    for device in guard.snapshot.devices.iter_mut() {
                        device.accounts.retain(|a| a.provider_id != provider_id);
                    }
                }
                guard.snapshot.error = None;
                Some(guard.snapshot.clone())
            }
        };
        let saved = maybe_snap.is_some() && save_res.is_ok();
        if let Some(snap) = maybe_snap {
            self.emit_snapshot(snap);
        }
        if saved && enabled {
            let svc = self.clone();
            tokio::spawn(async move {
                svc.refresh().await;
            });
        }
        self.snapshot().await
    }
}

fn is_retryable_link_error(code: Option<&str>, message: &str) -> bool {
    if message == "操作已取消" {
        return false;
    }
    matches!(code, None | Some("LINK_NOT_OPEN" | "NOT_LINKED" | "NOT_CONNECTED"))
}

fn ready_single_pool_account(base: &Account, member: Option<&Account>) -> Option<Account> {
    let member = member?;
    if member.failed || member.windows.is_empty() {
        return None;
    }
    let mut account = member.clone();
    account.id = base.id.clone();
    account.provider_id = base.provider_id.clone();
    account.name = base.name.clone();
    Some(account)
}

fn split_pool(members: Option<Vec<Account>>) -> (Option<Vec<Account>>, Option<Account>) {
    match members {
        Some(members) if members.len() >= 2 => (Some(members), None),
        Some(members) => (None, members.into_iter().next()),
        None => (None, None),
    }
}

fn with_pool_details(mut account: Account, member: Option<Account>) -> Account {
    if let Some(member) = member {
        if account.identity.is_none() {
            account.identity = member.identity;
        }
        if !member.plan.is_empty() {
            account.plan = member.plan;
        }
    }
    account
}

fn dedup_preserve_order(ids: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        if seen.insert(id.clone()) {
            out.push(id.clone());
        }
    }
    out
}

fn friendly_auth_error(err: &AuthApiError, fallback: &str) -> String {
    match err.code.as_str() {
        "ORG_SSO_NOT_FOUND" => "未找到企业 SSO，请检查企业标识".to_string(),
        "INVALID_CODE" => "验证码不正确或已过期".to_string(),
        "RATE_LIMITED" => "请求过于频繁，请稍后再试".to_string(),
        "CAPTCHA_REQUIRED" => "当前登录需要人机验证，请使用企业 SSO".to_string(),
        "REGION_MISMATCH" => "此企业不在中国大陆版服务中".to_string(),
        _ => fallback.to_string(),
    }
}

fn friendly_message(msg: &str, fallback: &str) -> String {
    const SAFE_MESSAGES: &[&str] = &[
        "操作已取消",
        "登录已取消",
        "登录已超时，请重新登录",
        "企业授权未完成，请重新登录",
        "SSO 连接中断，请重新登录",
        "请先获取验证码",
        "请稍后再获取验证码",
        "登录验证失败，请重新登录",
        "电脑列表读取失败，请检查网络",
        "此账号需要绑定手机号或邮箱，请先在 Cindy 完成绑定",
        "钥匙串不可用，无法安全保存登录",
        "未找到企业 SSO，请检查企业标识",
        "验证码不正确或已过期",
        "请求过于频繁，请稍后再试",
        "当前登录需要人机验证，请使用企业 SSO",
        "此企业不在中国大陆版服务中",
    ];
    if SAFE_MESSAGES.contains(&msg) {
        msg.to_string()
    } else {
        fallback.to_string()
    }
}
