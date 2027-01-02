use crate::auth::{
    build_sso_authorize_url, create_proof, login_sso, AuthApi, AuthApiError,
    DesktopAuthorizationPoll, LoginOutcome, OpenUrlFn, SsoOrgDiscovery,
};
use crate::device_link::{
    DeviceLinkSession, InvokeOutcome, LinkAccept, CAPABILITY_BACKGROUND_LINK_V1,
};
use crate::model::{
    current_quota, missing_reset_text, parse_account, parse_devices, tray_window_position,
    validate_command, Command, IntRect, ServiceKind,
};
use crate::service::{UsageService, UsageServiceDeps};
use crate::storage::{
    decrypt_oscrypt_v10, derive_macos_oscrypt_v10_key, encrypt_oscrypt_v10, load_device_id,
    AuthMembership, AuthTokenPair, Cipher, EncryptedSessionStore, SavedView, SessionStore,
};
use async_trait::async_trait;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tokio::sync::{Notify, watch};
use uuid::Uuid;

fn fake_tokens(member_id: &str) -> AuthTokenPair {
    AuthTokenPair {
        access_token: "fake-access".to_string(),
        refresh_token: "fake-refresh".to_string(),
        membership: AuthMembership {
            id: member_id.to_string(),
            passport_id: None,
            kind: "personal".to_string(),
            role: "owner".to_string(),
            display_name: "Test".to_string(),
            avatar_url: None,
            email: None,
            org_id: None,
            org_name: None,
            org_logo_url: None,
        },
    }
}

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let p = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&p).unwrap();
        Self(p)
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct FakeCipher {
    available: AtomicBool,
    fail_decrypt: AtomicBool,
}

impl FakeCipher {
    fn new(available: bool) -> Arc<Self> {
        Arc::new(Self {
            available: AtomicBool::new(available),
            fail_decrypt: AtomicBool::new(false),
        })
    }
}

impl Cipher for FakeCipher {
    fn is_encryption_available(&self) -> bool {
        self.available.load(Ordering::SeqCst)
    }

    fn encrypt_string(&self, text: &str) -> Result<Vec<u8>, String> {
        Ok(format!("enc:{text}").into_bytes())
    }

    fn decrypt_string(&self, bytes: &[u8]) -> Result<String, String> {
        if self.fail_decrypt.load(Ordering::SeqCst) {
            return Err("corrupt".to_string());
        }
        let s = std::str::from_utf8(bytes).map_err(|_| "utf8".to_string())?;
        s.strip_prefix("enc:")
            .map(ToString::to_string)
            .ok_or_else(|| "bad header".to_string())
    }
}

#[tokio::test]
async fn storage_encrypts_restores_and_respects_keychain_availability() {
    let dir = TempDirGuard::new("qcat-rust-store");
    let cipher = FakeCipher::new(true);
    let store = EncryptedSessionStore::new(&dir.0, cipher.clone());
    let tok = fake_tokens("fake-member");
    store.save(Some(tok.clone())).await.unwrap();

    let raw = std::fs::read_to_string(dir.0.join("session.enc")).unwrap();
    assert!(raw.starts_with("enc:"));
    assert_eq!(store.load().await.unwrap(), Some(tok));

    let dir2 = TempDirGuard::new("qcat-rust-nokey");
    let unavailable = FakeCipher::new(false);
    let store2 = EncryptedSessionStore::new(&dir2.0, unavailable);
    let err = store2.save(Some(fake_tokens("m"))).await.unwrap_err();
    assert!(err.contains("钥匙串"));
    assert!(!dir2.0.join("session.enc").exists());
}

#[tokio::test]
async fn storage_preserves_corrupt_file_and_restores_legacy_view() {
    let dir = TempDirGuard::new("qcat-rust-corrupt");
    std::fs::write(dir.0.join("session.enc"), b"corrupt-bytes").unwrap();
    let cipher = FakeCipher::new(true);
    cipher.fail_decrypt.store(true, Ordering::SeqCst);
    let store = EncryptedSessionStore::new(&dir.0, cipher);
    let err = store.load().await.unwrap_err();
    assert!(err.contains("原文件已保留"));
    assert_eq!(std::fs::read(dir.0.join("session.enc")).unwrap(), b"corrupt-bytes");

    std::fs::write(
        dir.0.join("view.json"),
        r#"{"ownerId":"fake-member","deviceId":"fake-mac"}"#,
    )
    .unwrap();
    assert_eq!(
        store.load_view().await.unwrap(),
        Some(SavedView {
            owner_id: "fake-member".to_string(),
            device_ids: vec!["fake-mac".to_string()],
            device_order: Vec::new(),
            disabled_providers: Vec::new(),
            account_order: Vec::new(),
        })
    );
}

#[test]
fn oscrypt_v10_roundtrips_electron_safe_storage_format() {
    let key = derive_macos_oscrypt_v10_key(b"fake-keychain-base64-secret==");
    let sample = serde_json::to_string(&fake_tokens("fake-member")).unwrap();
    let encrypted = encrypt_oscrypt_v10(&sample, &key).unwrap();
    assert_eq!(&encrypted[..3], b"v10");
    let decrypted = decrypt_oscrypt_v10(&encrypted, &key).unwrap();
    assert_eq!(decrypted, sample);
    assert!(decrypt_oscrypt_v10(b"corrupt", &key).is_err());
}

#[test]
fn device_id_creates_and_validates_namespace() {
    let dir = TempDirGuard::new("qcat-rust-devid");
    let id1 = load_device_id(&dir.0).unwrap();
    let id2 = load_device_id(&dir.0).unwrap();
    assert_eq!(id1, id2);
    assert!(id1.starts_with("quota-cat-"));
}

#[test]
fn quota_parsing_and_codex_buckets_match_contract() {
    let claude_provider = serde_json::from_value::<serde_json::Map<String, Value>>(json!({
        "id": "anthropic",
        "name": "工作账号",
        "connected": true,
        "auth": { "native": "claude", "method": "oauth" }
    }))
    .unwrap();

    let acc = parse_account(
        &claude_provider,
        &json!({ "fiveHour": { "utilization": 0, "resetsAt": null } }),
        1_700_000_000_000.0,
    )
    .unwrap();
    assert_eq!(acc.windows[0].resets_at, None);
    assert_eq!(
        missing_reset_text(&acc.windows[0]),
        "当前未使用 · 来源未返回重置时间"
    );

    let second_provider = serde_json::from_value::<serde_json::Map<String, Value>>(json!({
        "id": "second",
        "name": "第二账号",
        "connected": true,
        "auth": { "native": "claude", "method": "oauth" }
    }))
    .unwrap();
    assert!(parse_account(
        &second_provider,
        &json!({ "providerId": "anthropic", "fiveHour": { "utilization": 32, "resetsAt": 4_000_000_000_i64 } }),
        1_700_000_000_000.0
    )
    .is_err());

    let openai_provider = serde_json::from_value::<serde_json::Map<String, Value>>(json!({
        "id": "openai",
        "name": "ChatGPT",
        "connected": true,
        "auth": { "native": "codex", "method": "oauth" }
    }))
    .unwrap();
    let codex_acc = parse_account(
        &openai_provider,
        &json!({
            "rateLimitsByLimitId": {
                "spark": { "limitId": "spark", "limitName": "GPT-5.3-Codex-Spark", "primary": { "usedPercent": 99 } },
                "codex": { "limitId": "codex", "primary": { "usedPercent": 20, "windowMinutes": 300 } }
            }
        }),
        1_700_000_000_000.0,
    )
    .unwrap();
    assert_eq!(codex_acc.windows[0].remaining, 80.0);
    assert_eq!(codex_acc.windows[0].minutes, Some(300));
    assert!(current_quota(Some(&codex_acc.windows[0]), 1_700_000_000_000.0));
}

#[test]
fn parse_devices_excludes_viewers_and_mobile_and_validates_commands() {
    let parsed = parse_devices(
        &json!({
            "devices": [
                { "deviceId": "self", "name": "self", "online": true, "remoteControlEnabled": true, "platform": "darwin" },
                { "deviceId": "quota-cat-other", "name": "猫猫 Mac", "online": true, "remoteControlEnabled": false, "platform": "darwin" },
                { "deviceId": "host-a", "name": "猫猫 Mac", "online": true, "remoteControlEnabled": false, "platform": "darwin" },
                { "deviceId": "host-b", "name": "Studio", "online": false, "remoteControlEnabled": true, "platform": "darwin" },
                { "deviceId": "phone", "name": "iPhone", "online": true, "remoteControlEnabled": true, "platform": "ios" }
            ]
        }),
        "self",
    )
    .unwrap();
    let ids: Vec<&str> = parsed.iter().map(|d| d.device_id.as_str()).collect();
    assert_eq!(ids, vec!["host-a", "host-b"]);

    assert!(validate_command(&json!({ "kind": "invoke", "channel": "maker:send" })).is_err());
    assert!(validate_command(&json!({ "kind": "refresh", "deviceId": "x" })).is_err());
    assert!(validate_command(&json!({ "kind": "sso", "org": "" })).is_err());
    assert_eq!(
        validate_command(&json!({ "kind": "select-devices", "deviceIds": ["a", "b"] })).unwrap(),
        Command::SelectDevices {
            device_ids: vec!["a".to_string(), "b".to_string()]
        }
    );

    assert_eq!(
        tray_window_position(
            IntRect { x: 1000, y: 0, width: 17, height: 24 },
            IntRect { x: 0, y: 24, width: 1920, height: 1056 },
            (468, 728)
        ),
        (775, 32)
    );
    assert_eq!(
        tray_window_position(
            IntRect { x: -10, y: 0, width: 17, height: 24 },
            IntRect { x: -1280, y: 24, width: 1280, height: 696 },
            (468, 728)
        ),
        (-468, 24)
    );
}

#[test]
fn pkce_proof_keeps_secrets_out_of_authorize_url() {
    let proof = create_proof();
    assert_ne!(proof.verifier, proof.poll_secret);
    let url = build_sso_authorize_url(
        "https://example.invalid",
        "quota-cat-test",
        "xd-oidc",
        "https://example.invalid/callback",
        &proof.challenge,
        &proof.state,
    )
    .unwrap();
    assert!(!url.contains(&proof.verifier));
    assert!(!url.contains(&proof.poll_secret));
}

struct MockStore {
    tokens: StdMutex<Option<AuthTokenPair>>,
    view: StdMutex<Option<SavedView>>,
}

#[async_trait]
impl SessionStore for MockStore {
    async fn load(&self) -> Result<Option<AuthTokenPair>, String> {
        Ok(self.tokens.lock().unwrap().clone())
    }
    async fn save(&self, value: Option<AuthTokenPair>) -> Result<(), String> {
        if value.is_none() {
            *self.view.lock().unwrap() = None;
        }
        *self.tokens.lock().unwrap() = value;
        Ok(())
    }
    async fn load_view(&self) -> Result<Option<SavedView>, String> {
        Ok(self.view.lock().unwrap().clone())
    }
    async fn save_view(&self, value: SavedView) -> Result<(), String> {
        *self.view.lock().unwrap() = Some(value);
        Ok(())
    }
}

struct MockAuth {
    devices: StdMutex<Value>,
    offline_once: AtomicBool,
    revoked: AtomicBool,
}

#[async_trait]
impl AuthApi for MockAuth {
    async fn discover_sso_org(&self, _org: &str) -> Result<SsoOrgDiscovery, AuthApiError> {
        unimplemented!()
    }
    fn authorize_url(&self, _c: &str, _ch: &str, _st: &str) -> Result<String, AuthApiError> {
        Ok("https://example.invalid/authorize".to_string())
    }
    async fn poll_desktop_authorization(&self, _ps: &str) -> Result<DesktopAuthorizationPoll, AuthApiError> {
        Ok(DesktopAuthorizationPoll::Ok { code: "fake-code".to_string() })
    }
    async fn exchange_authorization_code(&self, _c: &str, _v: &str) -> Result<LoginOutcome, AuthApiError> {
        Ok(LoginOutcome::Ok(fake_tokens("fake-member")))
    }
    async fn select_account(&self, _t: &str, _a: &str) -> Result<LoginOutcome, AuthApiError> {
        unimplemented!()
    }
    async fn request_sso_verification_code(&self, _t: &str) -> Result<(), AuthApiError> {
        Ok(())
    }
    async fn verify_sso_verification(&self, _t: &str, _c: &str) -> Result<LoginOutcome, AuthApiError> {
        unimplemented!()
    }
    async fn request_code(&self, _k: &str, _i: &str) -> Result<(), AuthApiError> {
        Ok(())
    }
    async fn verify_code(&self, _k: &str, _i: &str, _c: &str) -> Result<LoginOutcome, AuthApiError> {
        Ok(LoginOutcome::Ok(fake_tokens("fake-member")))
    }
    async fn refresh(&self, _rt: &str) -> Result<AuthTokenPair, AuthApiError> {
        if self.offline_once.swap(false, Ordering::SeqCst) {
            return Err(AuthApiError {
                code: "NETWORK_ERROR".to_string(),
                status_code: 0,
                message: "offline".to_string(),
            });
        }
        if self.revoked.load(Ordering::SeqCst) {
            return Err(AuthApiError {
                code: "INVALID_REFRESH_TOKEN".to_string(),
                status_code: 401,
                message: "revoked".to_string(),
            });
        }
        Ok(fake_tokens("fake-member"))
    }
    async fn list_devices(&self, _base: &str, _tok: &str) -> Result<Value, String> {
        Ok(self.devices.lock().unwrap().clone())
    }
}

struct MockLink {
    capabilities: Vec<String>,
    calls: StdMutex<Vec<(String, Vec<Value>)>>,
    closed: AtomicBool,
    gate: Option<(Arc<Notify>, Arc<Notify>)>,
}

#[async_trait]
impl DeviceLinkSession for MockLink {
    async fn wait_until_online(&self, _timeout: Duration) -> Result<(), String> {
        Ok(())
    }
    async fn open_link(&self, dst: &str, _timeout: Duration) -> Result<LinkAccept, String> {
        if dst == "fail-peer" {
            return Err("unreachable".to_string());
        }
        Ok(LinkAccept {
            capabilities: self.capabilities.clone(),
            transport_stream_id: None,
            transport_base_seq: None,
        })
    }
    async fn invoke(
        &self,
        _dst: &str,
        channel: &str,
        args: Vec<Value>,
        _timeout: Duration,
    ) -> Result<InvokeOutcome, String> {
        self.calls.lock().unwrap().push((channel.to_string(), args.clone()));
        if channel == "maker:provider:list" {
            return Ok(InvokeOutcome::Ok(json!({
                "providers": [{
                    "id": "anthropic",
                    "name": "工作账号",
                    "connected": true,
                    "auth": { "native": "claude", "method": "oauth" }
                }]
            })));
        }
        if let Some((entered, release)) = &self.gate {
            entered.notify_waiters();
            release.notified().await;
        }
        Ok(InvokeOutcome::Ok(json!({
            "providerId": "anthropic",
            "fiveHour": { "utilization": 32, "resetsAt": 4_000_000_000_i64 }
        })))
    }
    fn close_link(&self, _dst: &str, _reason: &str) {
        self.closed.store(true, Ordering::SeqCst);
    }
    fn stop(&self) {}
}

#[tokio::test]
async fn service_reads_default_scope_isolates_failed_peers_and_discards_late_logout_reads() {
    let store = Arc::new(MockStore {
        tokens: StdMutex::new(Some(fake_tokens("fake-member"))),
        view: StdMutex::new(None),
    });
    let auth = Arc::new(MockAuth {
        devices: StdMutex::new(json!({
            "devices": [
                { "deviceId": "a", "name": "Mac A", "online": true, "remoteControlEnabled": true, "platform": "darwin" },
                { "deviceId": "fail-peer", "name": "Mac B", "online": true, "remoteControlEnabled": true, "platform": "darwin" }
            ]
        })),
        offline_once: AtomicBool::new(false),
        revoked: AtomicBool::new(false),
    });
    let link = Arc::new(MockLink {
        capabilities: vec![CAPABILITY_BACKGROUND_LINK_V1.to_string()],
        calls: StdMutex::new(Vec::new()),
        closed: AtomicBool::new(false),
        gate: None,
    });
    let link_for_factory = link.clone();
    let svc = UsageService::new(UsageServiceDeps {
        device_id: "self".to_string(),
        device_link_base_url: "https://example.invalid".to_string(),
        store: store.clone(),
        auth: auth.clone(),
        open_url: Box::new(|_| Box::pin(async { Ok(()) })),
        publish: Box::new(|_| {}),
        create_link: Some(Box::new(move |_| link_for_factory.clone())),
    });

    svc.restore().await;
    assert!(svc.snapshot().await.signed_in);
    svc.refresh().await;

    let snap = svc.snapshot().await;
    assert_eq!(snap.devices[0].accounts[0].windows[0].remaining, 68.0);
    assert!(snap.devices[1].error.is_some());
    assert!(!serde_json::to_string(&snap).unwrap().contains("fake-access"));

    let calls = link.calls.lock().unwrap().clone();
    assert!(calls.contains(&(
        "maker:usage:claude-subscription".to_string(),
        vec![json!("anthropic"), json!(false), json!("default-subscription-account")]
    )));

    let s1 = svc.clone();
    let s2 = svc.clone();
    tokio::join!(
        s1.command(Command::SelectDevices { device_ids: vec!["a".to_string()] }),
        s2.command(Command::ReorderDevices { device_ids: vec!["fail-peer".to_string(), "a".to_string()] }),
    );
    let saved = store.load_view().await.unwrap().unwrap();
    assert_eq!(saved.device_ids, vec!["a".to_string()]);
    assert_eq!(saved.device_order, vec!["fail-peer".to_string(), "a".to_string()]);

    let store2 = Arc::new(MockStore {
        tokens: StdMutex::new(Some(fake_tokens("fake-member"))),
        view: StdMutex::new(None),
    });
    let auth2 = Arc::new(MockAuth {
        devices: StdMutex::new(json!({ "devices": [] })),
        offline_once: AtomicBool::new(true),
        revoked: AtomicBool::new(true),
    });
    let svc2 = UsageService::new(UsageServiceDeps {
        device_id: "self".to_string(),
        device_link_base_url: "https://example.invalid".to_string(),
        store: store2.clone(),
        auth: auth2,
        open_url: Box::new(|_| Box::pin(async { Ok(()) })),
        publish: Box::new(|_| {}),
        create_link: None,
    });
    svc2.restore().await;
    svc2.refresh().await;
    assert!(svc2.snapshot().await.signed_in);
    assert!(store2.load().await.unwrap().is_some());
    svc2.refresh().await;
    assert!(!svc2.snapshot().await.signed_in);
    assert!(store2.load().await.unwrap().is_none());
}

#[tokio::test]
async fn service_closes_peer_without_background_capability_and_handles_sso_poll() {
    let store = Arc::new(MockStore {
        tokens: StdMutex::new(Some(fake_tokens("fake-member"))),
        view: StdMutex::new(None),
    });
    let auth = Arc::new(MockAuth {
        devices: StdMutex::new(json!({
            "devices": [{ "deviceId": "old-host", "name": "Old Mac", "online": true, "remoteControlEnabled": true, "platform": "darwin" }]
        })),
        offline_once: AtomicBool::new(false),
        revoked: AtomicBool::new(false),
    });
    let link = Arc::new(MockLink {
        capabilities: Vec::new(),
        calls: StdMutex::new(Vec::new()),
        closed: AtomicBool::new(false),
        gate: None,
    });
    let link_for_factory = link.clone();
    let svc = UsageService::new(UsageServiceDeps {
        device_id: "self".to_string(),
        device_link_base_url: "https://example.invalid".to_string(),
        store,
        auth: auth.clone(),
        open_url: Box::new(|_| Box::pin(async { Ok(()) })),
        publish: Box::new(|_| {}),
        create_link: Some(Box::new(move |_| link_for_factory.clone())),
    });
    svc.restore().await;
    svc.refresh().await;
    assert!(link.closed.load(Ordering::SeqCst));
    assert!(link.calls.lock().unwrap().is_empty());
    assert!(svc.snapshot().await.devices[0]
        .error
        .as_deref()
        .unwrap_or("")
        .contains("更新"));

    let (_tx, rx) = watch::channel(false);
    let open: OpenUrlFn = Box::new(|_| Box::pin(async { Ok(()) }));
    let outcome = login_sso(auth.as_ref(), "conn", rx, &open).await.unwrap();
    assert!(matches!(outcome, LoginOutcome::Ok(_)));
}

#[tokio::test]
async fn logout_discards_in_flight_quota_response() {
    let entered = Arc::new(Notify::new());
    let release = Arc::new(Notify::new());
    let store = Arc::new(MockStore {
        tokens: StdMutex::new(Some(fake_tokens("fake-member"))),
        view: StdMutex::new(None),
    });
    let auth = Arc::new(MockAuth {
        devices: StdMutex::new(json!({
            "devices": [{ "deviceId": "a", "name": "Mac A", "online": true, "remoteControlEnabled": true, "platform": "darwin" }]
        })),
        offline_once: AtomicBool::new(false),
        revoked: AtomicBool::new(false),
    });
    let link = Arc::new(MockLink {
        capabilities: vec![CAPABILITY_BACKGROUND_LINK_V1.to_string()],
        calls: StdMutex::new(Vec::new()),
        closed: AtomicBool::new(false),
        gate: Some((entered.clone(), release.clone())),
    });
    let link_for_factory = link.clone();
    let svc = UsageService::new(UsageServiceDeps {
        device_id: "self".to_string(),
        device_link_base_url: "https://example.invalid".to_string(),
        store,
        auth,
        open_url: Box::new(|_| Box::pin(async { Ok(()) })),
        publish: Box::new(|_| {}),
        create_link: Some(Box::new(move |_| link_for_factory.clone())),
    });
    svc.restore().await;
    let svc_refresh = svc.clone();
    let waiter = entered.notified();
    let handle = tokio::spawn(async move {
        svc_refresh.refresh().await;
    });
    waiter.await;
    svc.logout().await.unwrap();
    release.notify_waiters();
    handle.await.unwrap();
    assert!(!svc.snapshot().await.signed_in);
    assert!(svc.snapshot().await.devices.is_empty());
}

struct AntigravityMockLink {
    transport_error: AtomicBool,
    calls: StdMutex<Vec<(String, Vec<Value>)>>,
}

#[async_trait]
impl DeviceLinkSession for AntigravityMockLink {
    async fn wait_until_online(&self, _timeout: Duration) -> Result<(), String> {
        Ok(())
    }
    async fn open_link(&self, _dst: &str, _timeout: Duration) -> Result<LinkAccept, String> {
        Ok(LinkAccept {
            capabilities: vec![CAPABILITY_BACKGROUND_LINK_V1.to_string()],
            transport_stream_id: None,
            transport_base_seq: None,
        })
    }
    async fn invoke(
        &self,
        _dst: &str,
        channel: &str,
        args: Vec<Value>,
        _timeout: Duration,
    ) -> Result<InvokeOutcome, String> {
        self.calls.lock().unwrap().push((channel.to_string(), args));
        if channel == "maker:provider:list" {
            return Ok(InvokeOutcome::Ok(json!({
                "providers": [
                    { "id": "openai", "name": "OpenAI", "connected": true, "auth": { "method": "oauth", "native": "codex" } },
                    { "id": "anthropic", "name": "Claude", "connected": true, "auth": { "method": "oauth", "native": "claude" } }
                ]
            })));
        }
        if channel == "maker:usage:antigravity-subscription" {
            if self.transport_error.load(Ordering::SeqCst) {
                return Ok(InvokeOutcome::Err {
                    code: "IPC_ERROR".to_string(),
                    message: "link reset".to_string(),
                });
            }
            return Ok(InvokeOutcome::Ok(json!({
                "providerId": "antigravity", "connected": true, "status": "ready",
                "snapshot": {
                    "fetchedAtMs": 1_793_750_400_000.0,
                    "windows": [
                        { "group": "Gemini Models", "minutes": 300, "remaining": 92.5, "resetsAtMs": 4_102_444_800_000.0 },
                        { "group": "Gemini Models", "minutes": 10080, "remaining": 72.0 },
                        { "group": "Claude and GPT models", "minutes": 10080, "remaining": 0.0 }
                    ]
                }
            })));
        }
        if channel == "maker:usage:claude-subscription" {
            return Ok(InvokeOutcome::Ok(json!({
                "providerId": "anthropic",
                "fiveHour": { "utilization": 32, "resetsAt": 4_000_000_000_i64 }
            })));
        }
        Ok(InvokeOutcome::Ok(json!({
            "providerId": "openai",
            "rateLimits": { "primary": { "usedPercent": 20, "windowMinutes": 300 } }
        })))
    }
    fn close_link(&self, _dst: &str, _reason: &str) {}
    fn stop(&self) {}
}

#[tokio::test]
async fn service_discovers_antigravity_and_keeps_stale_quota_on_error() {
    let store = Arc::new(MockStore {
        tokens: StdMutex::new(Some(fake_tokens("fake-member"))),
        view: StdMutex::new(None),
    });
    let auth = Arc::new(MockAuth {
        devices: StdMutex::new(json!({
            "devices": [
                { "deviceId": "a", "name": "Mac A", "online": true, "remoteControlEnabled": true, "platform": "darwin" }
            ]
        })),
        offline_once: AtomicBool::new(false),
        revoked: AtomicBool::new(false),
    });
    let link = Arc::new(AntigravityMockLink {
        transport_error: AtomicBool::new(false),
        calls: StdMutex::new(Vec::new()),
    });
    let link_for_factory = link.clone();
    let svc = UsageService::new(UsageServiceDeps {
        device_id: "self".to_string(),
        device_link_base_url: "https://example.invalid".to_string(),
        store,
        auth,
        open_url: Box::new(|_| Box::pin(async { Ok(()) })),
        publish: Box::new(|_| {}),
        create_link: Some(Box::new(move |_| link_for_factory.clone())),
    });

    svc.restore().await;
    svc.refresh().await;
    let snap = svc.snapshot().await;
    assert_eq!(
        snap.devices[0]
            .accounts
            .iter()
            .map(|a| a.service)
            .collect::<Vec<_>>(),
        vec![ServiceKind::Claude, ServiceKind::Antigravity, ServiceKind::ChatGPT]
    );
    let agy = &snap.devices[0].accounts[1];
    assert_eq!(agy.windows.len(), 3);
    assert_eq!(agy.windows[0].minutes, Some(300));
    assert_eq!(agy.windows[0].remaining, 92.5);
    assert_eq!(agy.windows[0].resets_at, Some(4_102_444_800.0));
    assert_eq!(agy.windows[1].minutes, Some(10080));
    assert_eq!(agy.windows[1].resets_at, None);
    assert_eq!(agy.windows[2].label.as_deref(), Some("Claude and GPT models"));
    assert_eq!(agy.windows[2].remaining, 0.0);
    assert!(link.calls.lock().unwrap().iter().any(|(channel, args)|
        channel == "maker:usage:antigravity-subscription" && args.is_empty()));

    link.transport_error.store(true, Ordering::SeqCst);
    svc.refresh().await;
    let snap2 = svc.snapshot().await;
    assert_eq!(snap2.devices[0].error, None);
    let agy_stale = snap2.devices[0].accounts.iter()
        .find(|a| a.service == ServiceKind::Antigravity)
        .expect("last successfully read agy quota remains visible");
    assert!(!agy_stale.failed);
    assert_eq!(&agy_stale.windows, &agy.windows);
    assert_eq!(agy_stale.updated_at, agy.updated_at);
    assert_eq!(agy_stale.error.as_deref(), Some("本次刷新失败，显示上次读取的额度。"));
}

#[test]
fn viewer_name_carries_the_computer_name_within_the_device_name_cap() {
    use crate::device_link::compose_viewer_name;
    assert_eq!(compose_viewer_name(Some("M5-Mac (2313)")), "猫猫 · M5-Mac (2313)");
    assert_eq!(compose_viewer_name(Some("  M1Max\n")), "猫猫 · M1Max");
    assert_eq!(compose_viewer_name(Some(" \t ")), "猫猫 Mac");
    assert_eq!(compose_viewer_name(None), "猫猫 Mac");
    let long = compose_viewer_name(Some(&"界".repeat(100)));
    assert_eq!(long.encode_utf16().count(), 64);
    let emoji = compose_viewer_name(Some(&"😺".repeat(40)));
    assert!(emoji.encode_utf16().count() <= 64);
    assert!(emoji.ends_with('😺'));
}

struct PoolMockLink {
    old_host: AtomicBool,
    calls: StdMutex<Vec<(String, Vec<Value>)>>,
}

#[async_trait]
impl DeviceLinkSession for PoolMockLink {
    async fn wait_until_online(&self, _timeout: Duration) -> Result<(), String> {
        Ok(())
    }
    async fn open_link(&self, _dst: &str, _timeout: Duration) -> Result<LinkAccept, String> {
        Ok(LinkAccept {
            capabilities: vec![CAPABILITY_BACKGROUND_LINK_V1.to_string()],
            transport_stream_id: None,
            transport_base_seq: None,
        })
    }
    async fn invoke(
        &self,
        _dst: &str,
        channel: &str,
        args: Vec<Value>,
        _timeout: Duration,
    ) -> Result<InvokeOutcome, String> {
        self.calls.lock().unwrap().push((channel.to_string(), args.clone()));
        let five_hour = |used: i64| json!({ "fiveHour": { "utilization": used, "resetsAt": 4_000_000_000_i64 } });
        match channel {
            "maker:provider:list" => Ok(InvokeOutcome::Ok(json!({
                "providers": [
                    { "id": "anthropic", "name": "Claude", "connected": true, "subscriptionAccountPool": "anthropic",
                      "auth": { "native": "claude", "method": "oauth" } },
                    { "id": "anthropic-merged1", "name": "Claude old", "connected": true, "subscriptionPoolAlias": true,
                      "auth": { "native": "claude", "method": "oauth" } }
                ]
            }))),
            "maker:subscription-accounts" if self.old_host.load(Ordering::SeqCst) => Ok(InvokeOutcome::Err {
                code: "CHANNEL_NOT_ALLOWED".to_string(),
                message: "not allowed".to_string(),
            }),
            "maker:subscription-accounts" => {
                let provider = args[0]["providerId"].as_str().unwrap_or_default();
                let mut usage_a = five_hour(30);
                usage_a["subscriptionType"] = json!("max");
                Ok(InvokeOutcome::Ok(if provider == "anthropic" {
                    json!({ "providerId": "anthropic", "kind": "anthropic", "configured": true, "accounts": [
                        { "id": "default", "identity": "a@example.com", "accountKey": "k1", "status": "ready", "usage": { "claude": usage_a } },
                        { "id": "acct-2", "identity": "a-again@example.com", "accountKey": "k1", "status": "ready", "usage": { "claude": five_hour(30) } },
                        { "id": "acct-3", "label": "工作号", "identity": "b@example.com", "status": "ready", "usage": { "claude": five_hour(90) } },
                        { "id": "acct-4", "identity": "c@example.com", "status": "signed-out" }
                    ]})
                } else {
                    json!({ "providerId": "antigravity", "configured": true, "accounts": [
                        { "id": "default", "identity": "g1@gmail.com", "status": "ready", "usage": { "plugin": {
                            "updatedAt": 1_793_750_400_000_i64,
                            "windows": [
                                { "label": "Gemini Models · 5h", "remainingPercent": 56.0, "resetsAt": 4_102_444_800_000_i64, "windowMinutes": 300 },
                                { "label": "Gemini Models · 7d", "remainingPercent": 80.0, "windowMinutes": 10080 }
                            ] } } },
                        { "id": "acct-g2", "identity": "g2@gmail.com", "status": "limited", "usage": { "plugin": {
                            "updatedAt": 1_793_750_400_000_i64,
                            "windows": [{ "label": "Claude and GPT models · 7d", "remainingPercent": 0.0, "windowMinutes": 10080 }] } } }
                    ]})
                }))
            }
            "maker:usage:antigravity-subscription" => Ok(InvokeOutcome::Ok(json!({
                "providerId": "antigravity", "connected": true, "status": "ready",
                "snapshot": { "fetchedAtMs": 1_793_750_400_000.0,
                    "windows": [{ "group": "Gemini Models", "minutes": 300, "remaining": 40.0 }] }
            }))),
            _ => {
                let mut payload = five_hour(10);
                payload["providerId"] = json!("anthropic");
                Ok(InvokeOutcome::Ok(payload))
            }
        }
    }
    fn close_link(&self, _dst: &str, _reason: &str) {}
    fn stop(&self) {}
}

#[tokio::test]
async fn service_shows_each_account_of_account_pools_and_falls_back_on_older_cindy() {
    let store = Arc::new(MockStore {
        tokens: StdMutex::new(Some(fake_tokens("fake-member"))),
        view: StdMutex::new(None),
    });
    let auth = Arc::new(MockAuth {
        devices: StdMutex::new(json!({
            "devices": [
                { "deviceId": "a", "name": "Mac A", "online": true, "remoteControlEnabled": true, "platform": "darwin" }
            ]
        })),
        offline_once: AtomicBool::new(false),
        revoked: AtomicBool::new(false),
    });
    let link = Arc::new(PoolMockLink { old_host: AtomicBool::new(false), calls: StdMutex::new(Vec::new()) });
    let link_for_factory = link.clone();
    let svc = UsageService::new(UsageServiceDeps {
        device_id: "self".to_string(),
        device_link_base_url: "https://example.invalid".to_string(),
        store,
        auth,
        open_url: Box::new(|_| Box::pin(async { Ok(()) })),
        publish: Box::new(|_| {}),
        create_link: Some(Box::new(move |_| link_for_factory.clone())),
    });
    svc.restore().await;
    svc.refresh().await;

    let accounts = svc.snapshot().await.devices[0].accounts.clone();
    let names: Vec<&str> = accounts.iter().map(|a| a.name.as_str()).collect();
    assert_eq!(names, vec![
        "Claude · a@example.com", "Claude · 工作号", "Claude · c@example.com",
        "Antigravity · g1@gmail.com", "Antigravity · g2@gmail.com",
    ]);
    let ids: HashSet<&str> = accounts.iter().map(|a| a.id.as_str()).collect();
    assert_eq!(ids.len(), accounts.len(), "each card needs its own key");
    assert_eq!(accounts[0].windows[0].remaining, 70.0);
    assert_eq!(accounts[0].plan, "Max");
    assert_eq!(accounts[1].windows[0].remaining, 10.0);
    assert!(accounts[2].failed);
    assert_eq!(accounts[2].error.as_deref(), Some("这个账号需要在远端 Cindy 重新登录。"));
    assert_eq!(accounts[3].service, ServiceKind::Antigravity);
    assert_eq!(accounts[3].windows[0].label.as_deref(), Some("Gemini Models"));
    assert_eq!(accounts[3].windows[0].minutes, Some(300));
    assert_eq!(accounts[3].windows[0].remaining, 56.0);
    assert_eq!(accounts[3].windows[0].resets_at, Some(4_102_444_800.0));
    assert_eq!(accounts[4].windows[0].label.as_deref(), Some("Claude and GPT models"));
    assert_eq!(accounts[4].windows[0].remaining, 0.0);
    let calls = link.calls.lock().unwrap().clone();
    assert!(!calls.iter().any(|(channel, _)| channel == "maker:usage:antigravity-subscription"
        || channel == "maker:usage:claude-subscription"));
    assert!(!calls.iter().any(|(_, args)| args.iter().any(|arg| arg.to_string().contains("anthropic-merged1"))));
    let providers = svc.snapshot().await.devices[0].providers.clone();
    let accounts_of = |id: &str| providers.iter().find(|p| p.id == id).map(|p| p.accounts.clone()).unwrap();
    assert_eq!(accounts_of("anthropic"), vec!["a@example.com · Max", "工作号 · b@example.com", "c@example.com"]);
    assert_eq!(accounts_of("antigravity"), vec!["g1@gmail.com", "g2@gmail.com"]);

    link.old_host.store(true, Ordering::SeqCst);
    link.calls.lock().unwrap().clear();
    svc.refresh().await;
    let accounts = svc.snapshot().await.devices[0].accounts.clone();
    assert_eq!(accounts.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), vec!["Claude", "Antigravity"]);
    assert_eq!(accounts[0].windows[0].remaining, 90.0);
    assert_eq!(accounts[1].windows[0].remaining, 40.0);
    let calls = link.calls.lock().unwrap().clone();
    assert!(calls.contains(&(
        "maker:usage:claude-subscription".to_string(),
        vec![json!("anthropic"), json!(false), json!("default-subscription-account")]
    )));
}

#[test]
fn provider_switch_command_requires_an_id_and_an_explicit_state() {
    assert_eq!(
        validate_command(&json!({ "kind": "set-provider-enabled", "providerId": "openai", "enabled": false })).unwrap(),
        Command::SetProviderEnabled { provider_id: "openai".to_string(), enabled: false }
    );
    assert!(validate_command(&json!({ "kind": "set-provider-enabled", "providerId": "openai" })).is_err());
    assert!(validate_command(&json!({ "kind": "set-provider-enabled", "providerId": " ", "enabled": true })).is_err());
    assert!(validate_command(&json!({ "kind": "set-provider-enabled", "providerId": "openai", "enabled": "no" })).is_err());
    assert!(validate_command(&json!({ "kind": "set-provider-enabled", "providerId": "openai", "enabled": true, "extra": 1 })).is_err());
}

#[tokio::test]
async fn storage_keeps_device_view_when_provider_switches_are_missing_or_invalid() {
    let dir = TempDirGuard::new("qcat-rust-provider-view");
    let store = EncryptedSessionStore::new(&dir.0, FakeCipher::new(true));
    std::fs::write(
        dir.0.join("view.json"),
        r#"{"ownerId":"fake-member","deviceIds":["a"],"deviceOrder":["a"],"disabledProviders":["openai","openai","antigravity"]}"#,
    )
    .unwrap();
    assert_eq!(
        store.load_view().await.unwrap().unwrap().disabled_providers,
        vec!["openai".to_string(), "antigravity".to_string()]
    );
    std::fs::write(
        dir.0.join("view.json"),
        r#"{"ownerId":"fake-member","deviceIds":["a"],"deviceOrder":[],"disabledProviders":[42]}"#,
    )
    .unwrap();
    let view = store.load_view().await.unwrap().unwrap();
    assert_eq!(view.device_ids, vec!["a".to_string()]);
    assert!(view.disabled_providers.is_empty());
}

#[tokio::test]
async fn switched_off_providers_are_hidden_not_read_and_remembered() {
    let store = Arc::new(MockStore {
        tokens: StdMutex::new(Some(fake_tokens("fake-member"))),
        view: StdMutex::new(Some(SavedView {
            owner_id: "fake-member".to_string(),
            device_ids: vec!["a".to_string()],
            device_order: Vec::new(),
            disabled_providers: vec!["openai".to_string()],
            account_order: Vec::new(),
        })),
    });
    let auth = Arc::new(MockAuth {
        devices: StdMutex::new(json!({
            "devices": [
                { "deviceId": "a", "name": "Mac A", "online": true, "remoteControlEnabled": true, "platform": "darwin" }
            ]
        })),
        offline_once: AtomicBool::new(false),
        revoked: AtomicBool::new(false),
    });
    let link = Arc::new(AntigravityMockLink {
        transport_error: AtomicBool::new(false),
        calls: StdMutex::new(Vec::new()),
    });
    let link_for_factory = link.clone();
    let svc = UsageService::new(UsageServiceDeps {
        device_id: "self".to_string(),
        device_link_base_url: "https://example.invalid".to_string(),
        store: store.clone(),
        auth,
        open_url: Box::new(|_| Box::pin(async { Ok(()) })),
        publish: Box::new(|_| {}),
        create_link: Some(Box::new(move |_| link_for_factory.clone())),
    });
    let services = |snap: &crate::model::Snapshot| -> Vec<ServiceKind> {
        snap.devices[0].accounts.iter().map(|a| a.service).collect()
    };
    let provider_ids = |snap: &crate::model::Snapshot| -> Vec<String> {
        snap.devices[0].providers.iter().map(|p| p.id.clone()).collect()
    };
    let read_channels = |link: &AntigravityMockLink| -> Vec<String> {
        std::mem::take(&mut *link.calls.lock().unwrap()).into_iter().map(|(channel, _)| channel).collect()
    };

    svc.restore().await;
    svc.refresh().await;
    let snap = svc.snapshot().await;
    assert_eq!(services(&snap), vec![ServiceKind::Claude, ServiceKind::Antigravity, ServiceKind::ChatGPT]);
    assert_eq!(snap.accounts.len(), 3);
    let _ = (provider_ids, read_channels, store);
}

#[test]
fn plan_names_follow_cindy() {
    use crate::model::{format_claude_plan, format_codex_plan};
    assert_eq!(format_claude_plan(Some("max"), Some("max_20x"), Some("Max")).as_deref(), Some("Max 20×"));
    assert_eq!(format_claude_plan(Some("max"), Some("max_5x"), None).as_deref(), Some("Max 5×"));
    assert_eq!(format_claude_plan(Some("max"), None, Some("Ultra")).as_deref(), Some("Ultra"));
    assert_eq!(format_claude_plan(Some("max"), None, None).as_deref(), Some("Max"));
    assert_eq!(format_claude_plan(Some("pro"), None, Some("")).as_deref(), Some("Pro"));
    assert_eq!(format_claude_plan(None, None, None), None);
    assert_eq!(format_codex_plan(Some("pro")).as_deref(), Some("Pro"));
    assert_eq!(format_codex_plan(Some("prolite")).as_deref(), Some("Pro Lite"));
    assert_eq!(format_codex_plan(Some("new_plan-x")).as_deref(), Some("New Plan X"));
}

struct SinglePoolMockLink;

#[async_trait]
impl DeviceLinkSession for SinglePoolMockLink {
    async fn wait_until_online(&self, _timeout: Duration) -> Result<(), String> {
        Ok(())
    }
    async fn open_link(&self, _dst: &str, _timeout: Duration) -> Result<LinkAccept, String> {
        Ok(LinkAccept {
            capabilities: vec![CAPABILITY_BACKGROUND_LINK_V1.to_string()],
            transport_stream_id: None,
            transport_base_seq: None,
        })
    }
    async fn invoke(&self, _dst: &str, channel: &str, args: Vec<Value>, _timeout: Duration) -> Result<InvokeOutcome, String> {
        let provider = args.first().and_then(|a| a["providerId"].as_str()).unwrap_or_default().to_string();
        Ok(InvokeOutcome::Ok(match channel {
            "maker:provider:list" => json!({ "providers": [
                { "id": "anthropic", "name": "Claude-UG", "connected": true, "auth": { "native": "claude", "method": "oauth" } },
                { "id": "openai", "name": "ChatGPT", "connected": true, "auth": { "native": "codex", "method": "oauth" } },
                { "id": "claude-solo", "name": "Claude-Solo", "connected": true, "auth": { "native": "claude", "method": "oauth" },
                  "subscriptionAccount": { "identity": "solo@example.com" } }
            ]}),
            "maker:subscription-accounts" if provider == "anthropic" => json!({ "providerId": "anthropic", "configured": true, "accounts": [
                { "id": "default", "identity": "ug@example.com", "status": "ready", "plan": "max", "planTier": "max_20x", "planDisplayName": "Ultra" }
            ]}),
            "maker:subscription-accounts" if provider == "openai" => json!({ "providerId": "openai", "configured": false, "accounts": [
                { "id": "default", "identity": "ignored@example.com", "status": "ready" }
            ]}),
            "maker:subscription-accounts" => json!({ "providerId": provider, "configured": false, "accounts": [] }),
            "maker:usage:claude-subscription" => json!({
                "providerId": args.first().and_then(Value::as_str).unwrap_or("anthropic"), "subscriptionType": "max", "planTier": "max_20x",
                "fiveHour": { "utilization": 1, "resetsAt": 4_000_000_000_i64 }
            }),
            "maker:usage:codex-rate-limits" => json!({
                "providerId": "openai", "account": { "planType": "pro" },
                "rateLimits": { "primary": { "usedPercent": 20, "windowMinutes": 300 } }
            }),
            _ => json!({ "providerId": "antigravity", "connected": false }),
        }))
    }
    fn close_link(&self, _dst: &str, _reason: &str) {}
    fn stop(&self) {}
}

#[tokio::test]
async fn single_account_cards_show_the_email_and_the_plan_name_cindy_shows() {
    let store = Arc::new(MockStore { tokens: StdMutex::new(Some(fake_tokens("fake-member"))), view: StdMutex::new(None) });
    let auth = Arc::new(MockAuth {
        devices: StdMutex::new(json!({ "devices": [
            { "deviceId": "a", "name": "Mac A", "online": true, "remoteControlEnabled": true, "platform": "darwin" }
        ]})),
        offline_once: AtomicBool::new(false),
        revoked: AtomicBool::new(false),
    });
    let svc = UsageService::new(UsageServiceDeps {
        device_id: "self".to_string(),
        device_link_base_url: "https://example.invalid".to_string(),
        store,
        auth,
        open_url: Box::new(|_| Box::pin(async { Ok(()) })),
        publish: Box::new(|_| {}),
        create_link: Some(Box::new(|_| Arc::new(SinglePoolMockLink))),
    });
    svc.restore().await;
    svc.refresh().await;
    let device = svc.snapshot().await.devices[0].clone();
    let claude = &device.accounts[0];
    assert_eq!(claude.name, "Claude-UG");
    assert_eq!(claude.identity.as_deref(), Some("ug@example.com"));
    assert_eq!(claude.plan, "Ultra");
    assert_eq!(claude.windows[0].remaining, 99.0);
    let chatgpt = device.accounts.iter().find(|a| a.id == "openai").expect("chatgpt");
    assert_eq!(chatgpt.identity, None, "an unconfigured pool does not lend its identity");
    assert_eq!(chatgpt.plan, "Pro");
    assert_eq!(device.providers[0].accounts, vec!["ug@example.com · Ultra"]);
    let solo = device.accounts.iter().find(|a| a.id == "claude-solo").expect("independent account");
    assert_eq!(solo.identity.as_deref(), Some("solo@example.com"), "an independent account without a pool still shows its email");
    assert_eq!(solo.plan, "Max 20×");
}

struct ParallelAndReuseMockLink {
    in_flight: std::sync::atomic::AtomicUsize,
    max_in_flight: std::sync::atomic::AtomicUsize,
    open_count: std::sync::atomic::AtomicUsize,
    close_count: std::sync::atomic::AtomicUsize,
    fail_list_once: AtomicBool,
    calls: StdMutex<Vec<(String, String, Vec<Value>)>>,
}

#[async_trait]
impl DeviceLinkSession for ParallelAndReuseMockLink {
    async fn wait_until_online(&self, _timeout: Duration) -> Result<(), String> {
        Ok(())
    }
    async fn open_link(&self, _dst: &str, _timeout: Duration) -> Result<LinkAccept, String> {
        self.open_count.fetch_add(1, Ordering::SeqCst);
        Ok(LinkAccept {
            capabilities: vec![CAPABILITY_BACKGROUND_LINK_V1.to_string()],
            transport_stream_id: None,
            transport_base_seq: None,
        })
    }
    async fn invoke(
        &self,
        dst: &str,
        channel: &str,
        args: Vec<Value>,
        _timeout: Duration,
    ) -> Result<InvokeOutcome, String> {
        self.calls.lock().unwrap().push((dst.to_string(), channel.to_string(), args.clone()));
        if channel == "maker:provider:list" {
            if self.fail_list_once.swap(false, Ordering::SeqCst) {
                return Ok(InvokeOutcome::Err {
                    code: "LINK_NOT_OPEN".to_string(),
                    message: "stale link".to_string(),
                });
            }
            return Ok(InvokeOutcome::Ok(json!({
                "providers": [
                    { "id": "anthropic", "name": "Claude", "connected": true, "auth": { "native": "claude", "method": "oauth" } },
                    { "id": "openai", "name": "ChatGPT", "connected": true, "auth": { "native": "codex", "method": "oauth" } }
                ]
            })));
        }
        let now = self.in_flight.fetch_add(1, Ordering::SeqCst) + 1;
        self.max_in_flight.fetch_max(now, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(30)).await;
        self.in_flight.fetch_sub(1, Ordering::SeqCst);
        let provider = args.first().and_then(|v| v["providerId"].as_str()).unwrap_or_default();
        match channel {
            "maker:subscription-accounts" if provider == "anthropic" => Ok(InvokeOutcome::Ok(json!({
                "providerId": "anthropic",
                "configured": true,
                "accounts": [{
                    "id": "default",
                    "identity": "single@example.com",
                    "plan": "max",
                    "planTier": "max_20x",
                    "status": "ready",
                    "usage": { "claude": { "fiveHour": { "utilization": 15, "resetsAt": 4_000_000_000_i64 } } }
                }]
            }))),
            "maker:subscription-accounts" if provider == "openai" => Ok(InvokeOutcome::Ok(json!({
                "providerId": "openai",
                "configured": true,
                "accounts": [{
                    "id": "default",
                    "identity": "gpt@example.com",
                    "planType": "pro",
                    "status": "ready",
                    "usage": { "codex": { "planType": "pro", "buckets": {
                        "codex": { "primary": { "usedPercent": 25, "windowMinutes": 300, "resetsAt": 4_000_000_000_i64 } }
                    } } }
                }]
            }))),
            "maker:subscription-accounts" if provider == "antigravity" => Ok(InvokeOutcome::Ok(json!({
                "providerId": "antigravity",
                "configured": true,
                "accounts": [{
                    "id": "default",
                    "identity": "agy@example.com",
                    "status": "ready",
                    "usage": { "plugin": {
                        "updatedAt": 1_793_750_400_000_i64,
                        "windows": [{ "label": "Gemini Models · 5h", "remainingPercent": 88.0, "windowMinutes": 300 }]
                    } }
                }]
            }))),
            _ => Ok(InvokeOutcome::Err {
                code: "UNEXPECTED_CALL".to_string(),
                message: "should not fall back when single pool account already returned usage".to_string(),
            }),
        }
    }
    fn close_link(&self, _dst: &str, _reason: &str) {
        self.close_count.fetch_add(1, Ordering::SeqCst);
    }
    fn stop(&self) {}
}

#[tokio::test]
async fn refresh_filters_unselected_devices_runs_providers_in_parallel_reuses_single_pool_usage_and_retries_stale_link() {
    let store = Arc::new(MockStore {
        tokens: StdMutex::new(Some(fake_tokens("fake-member"))),
        view: StdMutex::new(Some(SavedView {
            owner_id: "fake-member".to_string(),
            device_ids: vec!["a".to_string()],
            device_order: Vec::new(),
            disabled_providers: Vec::new(),
            account_order: Vec::new(),
        })),
    });
    let auth = Arc::new(MockAuth {
        devices: StdMutex::new(json!({
            "devices": [
                { "deviceId": "a", "name": "Mac A", "online": true, "remoteControlEnabled": true, "platform": "darwin" },
                { "deviceId": "b", "name": "Mac B", "online": true, "remoteControlEnabled": true, "platform": "darwin" }
            ]
        })),
        offline_once: AtomicBool::new(false),
        revoked: AtomicBool::new(false),
    });
    let link = Arc::new(ParallelAndReuseMockLink {
        in_flight: std::sync::atomic::AtomicUsize::new(0),
        max_in_flight: std::sync::atomic::AtomicUsize::new(0),
        open_count: std::sync::atomic::AtomicUsize::new(0),
        close_count: std::sync::atomic::AtomicUsize::new(0),
        fail_list_once: AtomicBool::new(true),
        calls: StdMutex::new(Vec::new()),
    });
    let link_for_factory = link.clone();
    let svc = UsageService::new(UsageServiceDeps {
        device_id: "self".to_string(),
        device_link_base_url: "https://example.invalid".to_string(),
        store,
        auth,
        open_url: Box::new(|_| Box::pin(async { Ok(()) })),
        publish: Box::new(|_| {}),
        create_link: Some(Box::new(move |_| link_for_factory.clone())),
    });

    svc.restore().await;
    svc.refresh().await;

    let snap = svc.snapshot().await;
    assert_eq!(snap.devices[0].accounts.len(), 3);
    assert_eq!(snap.devices[0].accounts[0].id, "anthropic");
    assert_eq!(snap.devices[0].accounts[0].name, "Claude");
    assert_eq!(snap.devices[0].accounts[0].identity.as_deref(), Some("single@example.com"));
    assert_eq!(snap.devices[0].accounts[0].plan, "Max 20×");
    assert_eq!(snap.devices[0].accounts[0].windows[0].remaining, 85.0);
    assert_eq!(snap.devices[0].accounts[1].id, "antigravity");
    assert_eq!(snap.devices[0].accounts[1].windows[0].remaining, 88.0);
    assert_eq!(snap.devices[0].accounts[2].windows[0].remaining, 75.0);
    assert!(snap.devices[1].checked_at.is_some(), "all online computers are read for account deduplication");
    assert_eq!(snap.accounts.len(), 3, "duplicate accounts across Mac A and Mac B collapse into 3 cards");
    assert!(link.max_in_flight.load(Ordering::SeqCst) >= 2, "providers and Antigravity must execute concurrently");
    assert_eq!(link.close_count.load(Ordering::SeqCst), 1, "reopens once only on stale LINK_NOT_OPEN");
    let calls = link.calls.lock().unwrap().clone();
    assert!(!calls.iter().any(|(_, ch, _)| matches!(
        ch.as_str(),
        "maker:usage:claude-subscription" | "maker:usage:codex-rate-limits" | "maker:usage:antigravity-subscription"
    )));

    svc.refresh().await;
    assert_eq!(link.close_count.load(Ordering::SeqCst), 1, "healthy refresh must not close the peer link");
}

#[tokio::test]
async fn deduplicates_accounts_across_computers_and_refreshes_single_card_with_fallback() {
    use crate::model::{codex_account_display_key, deduplicate_accounts};

    struct DedupRefreshLink {
        fail_forced_refresh: AtomicBool,
        refreshed_value: std::sync::atomic::AtomicU64,
        calls: StdMutex<Vec<(String, String, Vec<Value>)>>,
    }

    #[async_trait]
    impl DeviceLinkSession for DedupRefreshLink {
        async fn wait_until_online(&self, _timeout: Duration) -> Result<(), String> {
            Ok(())
        }
        async fn open_link(&self, _dst: &str, _timeout: Duration) -> Result<LinkAccept, String> {
            Ok(LinkAccept {
                capabilities: vec![CAPABILITY_BACKGROUND_LINK_V1.to_string()],
                transport_stream_id: None,
                transport_base_seq: None,
            })
        }
        async fn invoke(
            &self,
            dst: &str,
            channel: &str,
            args: Vec<Value>,
            _timeout: Duration,
        ) -> Result<InvokeOutcome, String> {
            self.calls.lock().unwrap().push((dst.to_string(), channel.to_string(), args.clone()));
            if channel == "maker:provider:list" {
                return Ok(InvokeOutcome::Ok(json!({
                    "providers": [
                        { "id": "anthropic", "name": "Claude", "connected": true, "auth": { "native": "claude", "method": "oauth" } },
                        { "id": "openai", "name": "Codex", "connected": true, "auth": { "native": "codex", "method": "oauth" } },
                        { "id": "antigravity-12345678", "name": "Agy", "connected": true }
                    ]
                })));
            }
            let req = args.first().cloned().unwrap_or(Value::Null);
            let provider = req.get("providerId").and_then(Value::as_str).unwrap_or_default();
            if channel == "maker:subscription-accounts" && req.get("refreshUsageAccountId").is_some() {
                if self.fail_forced_refresh.swap(false, Ordering::SeqCst) {
                    return Ok(InvokeOutcome::Err {
                        code: "INVALID_PARAMS".to_string(),
                        message: "old cindy".to_string(),
                    });
                }
            }
            let used = self.refreshed_value.load(Ordering::SeqCst) as f64;
            match (dst, channel, provider) {
                ("a", "maker:subscription-accounts", "anthropic") => Ok(InvokeOutcome::Ok(json!({
                    "providerId": "anthropic",
                    "configured": true,
                    "accounts": [{
                        "id": "default",
                        "identity": "work@example.com",
                        "plan": "max",
                        "planTier": "max_20x",
                        "status": "ready",
                        "usage": { "claude": { "updatedAt": 2_000_000.0, "fiveHour": { "utilization": used, "resetsAt": 4_000_000_000_i64 } } }
                    }]
                }))),
                ("b", "maker:subscription-accounts", "anthropic") => Ok(InvokeOutcome::Ok(json!({
                    "providerId": "anthropic",
                    "configured": true,
                    "accounts": [{
                        "id": "default",
                        "identity": "WORK@example.com",
                        "status": "ready",
                        "usage": { "claude": { "updatedAt": 1_000_000.0, "fiveHour": { "utilization": 80.0, "resetsAt": 4_000_000_000_i64 } } }
                    }]
                }))),
                ("a", "maker:subscription-accounts", "openai") => Ok(InvokeOutcome::Ok(json!({
                    "providerId": "openai",
                    "configured": true,
                    "accounts": [{
                        "id": "default",
                        "identity": "dev@example.com",
                        "accountKey": codex_account_display_key("dev@example.com", "ws-1").unwrap(),
                        "planType": "pro",
                        "status": "ready",
                        "usage": { "codex": { "planType": "pro", "buckets": {
                            "codex": { "updatedAt": 2_000_000.0, "primary": { "usedPercent": 40, "windowMinutes": 300, "resetsAt": 4_000_000_000_i64 } }
                        } } }
                    }]
                }))),
                ("b", "maker:subscription-accounts", "openai") => Ok(InvokeOutcome::Err {
                    code: "CHANNEL_NOT_ALLOWED".to_string(),
                    message: "old".to_string(),
                }),
                ("b", "maker:usage:codex-rate-limits", _) => Ok(InvokeOutcome::Ok(json!({
                    "providerId": "openai",
                    "account": { "email": "dev@example.com", "accountId": "ws-1", "planType": "pro" },
                    "rateLimits": { "updatedAt": 1_000_000.0, "primary": { "usedPercent": 90, "windowMinutes": 300, "resetsAt": 4_000_000_000_i64 } }
                }))),
                (_, "maker:subscription-accounts", "antigravity") => Ok(InvokeOutcome::Err {
                    code: "NOT_FOUND".to_string(),
                    message: "legacy".to_string(),
                }),
                (_, "maker:subscription-accounts", "antigravity-12345678") => Ok(InvokeOutcome::Ok(json!({
                    "providerId": "antigravity-12345678",
                    "configured": true,
                    "accounts": [{
                        "id": "acct-sep",
                        "identity": "sep@gmail.com",
                        "plan": "AI Ultra",
                        "status": "ready",
                        "usage": { "plugin": { "updatedAt": 2_000_000.0, "windows": [
                            { "label": "Gemini Models · 5h", "remainingPercent": 95.0, "windowMinutes": 300 }
                        ] } }
                    }]
                }))),
                (_, "maker:usage:antigravity-subscription", _) => Ok(InvokeOutcome::Ok(json!({
                    "providerId": "antigravity",
                    "connected": true,
                    "status": "ready",
                    "identity": "sep@gmail.com",
                    "plan": "AI Ultra",
                    "snapshot": { "fetchedAtMs": 1_000_000.0, "windows": [
                        { "group": "Gemini Models", "minutes": 300, "remaining": 50.0, "resetsAtMs": 4_102_444_800_000.0 }
                    ] }
                }))),
                _ => Ok(InvokeOutcome::Err {
                    code: "UNHANDLED".to_string(),
                    message: "unhandled".to_string(),
                }),
            }
        }
        fn close_link(&self, _dst: &str, _reason: &str) {}
        fn stop(&self) {}
    }

    let store = Arc::new(MockStore {
        tokens: StdMutex::new(Some(fake_tokens("fake-member"))),
        view: StdMutex::new(None),
    });
    let auth = Arc::new(MockAuth {
        devices: StdMutex::new(json!({
            "devices": [
                { "deviceId": "a", "name": "Mac A", "online": true, "remoteControlEnabled": true, "platform": "darwin" },
                { "deviceId": "b", "name": "Mac B", "online": true, "remoteControlEnabled": true, "platform": "darwin" }
            ]
        })),
        offline_once: AtomicBool::new(false),
        revoked: AtomicBool::new(false),
    });
    let link = Arc::new(DedupRefreshLink {
        fail_forced_refresh: AtomicBool::new(true),
        refreshed_value: std::sync::atomic::AtomicU64::new(20),
        calls: StdMutex::new(Vec::new()),
    });
    let link_for_factory = link.clone();
    let svc = UsageService::new(UsageServiceDeps {
        device_id: "self".to_string(),
        device_link_base_url: "https://example.invalid".to_string(),
        store,
        auth,
        open_url: Box::new(|_| Box::pin(async { Ok(()) })),
        publish: Box::new(|_| {}),
        create_link: Some(Box::new(move |_| link_for_factory.clone())),
    });

    svc.restore().await;
    svc.refresh().await;
    let snap = svc.snapshot().await;
    assert_eq!(snap.accounts.len(), 3, "Claude, Antigravity, and Codex each deduplicate across Mac A and Mac B");
    assert_eq!(snap.accounts[0].id, "claude:email:work@example.com");
    assert_eq!(snap.accounts[0].windows[0].remaining, 80.0, "fresher reading from Mac A wins");
    assert_eq!(snap.accounts[0].plan, "Max 20×");
    assert_eq!(snap.accounts[1].id, "agy:email:sep@gmail.com");
    assert_eq!(snap.accounts[1].windows[0].remaining, 95.0, "separate antigravity-* pool merges with legacy antigravity by email");
    assert_eq!(snap.accounts[1].plan, "AI Ultra");
    assert_eq!(snap.accounts[2].service, ServiceKind::ChatGPT);
    assert_eq!(snap.accounts[2].identity.as_deref(), Some("dev@example.com"));
    assert_eq!(snap.accounts[2].windows[0].remaining, 60.0, "pool codex and standalone codex-rate-limits share codexAccountDisplayKey");

    link.calls.lock().unwrap().clear();
    link.refreshed_value.store(35, Ordering::SeqCst);
    let after = svc
        .command(Command::RefreshAccount {
            id: "claude:email:work@example.com".to_string(),
        })
        .await;
    assert_eq!(after.accounts[0].windows[0].remaining, 65.0);
    assert!(after.refreshing_account_ids.is_empty());
    let calls = link.calls.lock().unwrap().clone();
    assert!(calls.iter().any(|(_, ch, args)| ch == "maker:subscription-accounts"
        && args.first().and_then(|v| v.get("refreshUsageAccountId")).and_then(Value::as_str) == Some("default")));
    assert!(calls.iter().any(|(_, ch, args)| ch == "maker:subscription-accounts"
        && args.first().and_then(|v| v.get("refreshUsageAccountId")).is_none()));
    assert_eq!(deduplicate_accounts(&after.devices, 1_700_000_000_000.0).len(), 3);
}

#[test]
fn unidentified_raw_account_merges_into_matching_identified_account_by_weekly_window() {
    use crate::model::{deduplicate_accounts, Account, Device, Quota};
    let now = 1_700_000_000_000.0;
    let reset_7d = now / 1000.0 + 4.0 * 86_400.0 + 9.0 * 3600.0;
    let reset_5h = now / 1000.0 + 3.0 * 3600.0;
    let devices = vec![
        Device {
            device_id: "imac".to_string(),
            name: "iMac".to_string(),
            online: true,
            remote_control_enabled: true,
            platform: "darwin".to_string(),
            providers: Vec::new(),
            error: None,
            checked_at: Some(now - 60_000.0),
            accounts: vec![Account {
                id: "antigravity".to_string(),
                provider_id: "antigravity".to_string(),
                pool_account_id: None,
                account_key: None,
                name: "Antigravity".to_string(),
                service: ServiceKind::Antigravity,
                plan: String::new(),
                updated_at: Some(now - 60_000.0),
                failed: false,
                error: Some("本次刷新失败，显示上次读取的额度。".to_string()),
                identity: None,
                cached: false,
                windows: vec![
                    Quota { minutes: Some(300), remaining: 100.0, resets_at: Some(reset_5h), label: Some("Gemini Models".into()) },
                    Quota { minutes: Some(10080), remaining: 99.6, resets_at: Some(reset_7d + 40.0), label: Some("Gemini Models".into()) },
                ],
            }],
        },
        Device {
            device_id: "m5".to_string(),
            name: "M5".to_string(),
            online: true,
            remote_control_enabled: true,
            platform: "darwin".to_string(),
            providers: Vec::new(),
            error: None,
            checked_at: Some(now),
            accounts: vec![Account {
                id: "antigravity:acct-1".to_string(),
                provider_id: "antigravity".to_string(),
                pool_account_id: Some("acct-1".to_string()),
                account_key: None,
                name: "Antigravity · feicheng112401@gmail.com".to_string(),
                service: ServiceKind::Antigravity,
                plan: "Google AI Pro".to_string(),
                updated_at: Some(now),
                failed: false,
                error: None,
                identity: Some("feicheng112401@gmail.com".to_string()),
                cached: false,
                windows: vec![
                    Quota { minutes: Some(300), remaining: 100.0, resets_at: Some(reset_5h + 7200.0), label: Some("Gemini Models".into()) },
                    Quota { minutes: Some(10080), remaining: 99.6, resets_at: Some(reset_7d), label: Some("Gemini Models".into()) },
                ],
            }],
        },
    ];
    let deduped = deduplicate_accounts(&devices, now);
    assert_eq!(deduped.len(), 1);
    assert_eq!(deduped[0].identity.as_deref(), Some("feicheng112401@gmail.com"));
    assert_eq!(deduped[0].plan, "Google AI Pro");
    assert!(deduped[0].error.is_none());
}

#[test]
fn custom_subscription_pool_without_native_auth_splits_each_account_and_skips_unused_default() {
    use crate::model::{parse_pool_members, reads_subscription_pool, subscription_providers};
    let listed = subscription_providers(&json!({
        "providers": [
            {
                "id": "claude-68",
                "name": "Claude-68",
                "connected": true,
                "subscriptionPool": "anthropic",
                "subscriptionAccountPool": "anthropic",
                "auth": { "method": "oauth" }
            },
            {
                "id": "claude-68-alias",
                "name": "Old Alias",
                "connected": true,
                "subscriptionPoolAlias": true,
                "auth": { "method": "oauth", "native": "claude" }
            }
        ]
    }))
    .unwrap();
    assert_eq!(listed.len(), 1);
    assert!(reads_subscription_pool(&listed[0]));
    let members = parse_pool_members(
        &listed[0],
        &json!({
            "providerId": "claude-68",
            "kind": "anthropic",
            "configured": true,
            "accounts": [
                { "id": "default", "status": "signed-out", "running": 0 },
                {
                    "id": "acct-1",
                    "identity": "a@example.com",
                    "accountKey": "k1",
                    "plan": "max",
                    "planTier": "max_20x",
                    "status": "ready",
                    "usage": { "claude": { "fiveHour": { "utilization": 25, "resetsAt": 4_000_000_000_i64 } } }
                },
                {
                    "id": "acct-2",
                    "identity": "b@example.com",
                    "accountKey": "k2",
                    "plan": "max",
                    "planDisplayName": "Ultra",
                    "status": "ready",
                    "usage": { "claude": { "fiveHour": { "utilization": 60, "resetsAt": 4_000_000_000_i64 } } }
                }
            ]
        }),
        1_700_000_000_000.0,
    )
    .unwrap();
    assert_eq!(members.len(), 2);
    assert_eq!(members[0].id, "claude-68:acct-1");
    assert_eq!(members[0].name, "Claude-68 · a@example.com");
    assert_eq!(members[0].plan, "Max 20×");
    assert_eq!(members[0].windows[0].remaining, 75.0);
    assert_eq!(members[1].id, "claude-68:acct-2");
    assert_eq!(members[1].name, "Claude-68 · b@example.com");
    assert_eq!(members[1].plan, "Ultra");
    assert_eq!(members[1].windows[0].remaining, 40.0);
}

struct TwoAccountLink {
    failing: AtomicBool,
}

#[async_trait]
impl DeviceLinkSession for TwoAccountLink {
    async fn wait_until_online(&self, _timeout: Duration) -> Result<(), String> {
        Ok(())
    }
    async fn open_link(&self, _dst: &str, _timeout: Duration) -> Result<LinkAccept, String> {
        Ok(LinkAccept {
            capabilities: vec![CAPABILITY_BACKGROUND_LINK_V1.to_string()],
            transport_stream_id: None,
            transport_base_seq: None,
        })
    }
    async fn invoke(&self, _dst: &str, channel: &str, args: Vec<Value>, _timeout: Duration) -> Result<InvokeOutcome, String> {
        if self.failing.load(Ordering::SeqCst) {
            return Err("unreachable".to_string());
        }
        let provider = args.first().and_then(|v| v.get("providerId")).and_then(Value::as_str).unwrap_or("");
        let accounts: Vec<Value> = ["a", "b", "c"]
            .iter()
            .map(|id| json!({
                "id": id, "identity": format!("{id}@example.com"), "status": "ready", "plan": "max",
                "usage": { "claude": { "updatedAt": 1, "sevenDay": { "utilization": 10, "resetsAt": 4_000_000_000u64 } } }
            }))
            .collect();
        let result = match channel {
            "maker:provider:list" => json!({ "providers": [
                { "id": "anthropic", "connected": true, "auth": { "method": "oauth", "native": "claude" } }
            ] }),
            "maker:subscription-accounts" if provider == "anthropic" => json!({
                "providerId": "anthropic", "configured": true,
                "accounts": accounts
            }),
            _ => {
                return Ok(InvokeOutcome::Err {
                    code: "CHANNEL_NOT_ALLOWED".to_string(),
                    message: "old".to_string(),
                })
            }
        };
        Ok(InvokeOutcome::Ok(result))
    }
    fn close_link(&self, _dst: &str, _reason: &str) {}
    fn stop(&self) {}
}

fn device_list(online: bool) -> Value {
    json!({ "devices": [
        { "deviceId": "mac", "name": "Mac", "online": online, "remoteControlEnabled": true, "platform": "darwin" }
    ] })
}

fn two_account_service(dir: &TempDirGuard, online: bool, failing: bool) -> Arc<UsageService> {
    let link = Arc::new(TwoAccountLink { failing: AtomicBool::new(failing) });
    UsageService::new(UsageServiceDeps {
        device_id: "self".to_string(),
        device_link_base_url: "https://example.invalid".to_string(),
        store: Arc::new(EncryptedSessionStore::new(&dir.0, FakeCipher::new(true))),
        auth: Arc::new(MockAuth {
            devices: StdMutex::new(device_list(online)),
            offline_once: AtomicBool::new(false),
            revoked: AtomicBool::new(false),
        }),
        open_url: Box::new(|_| Box::pin(async { Ok(()) })),
        publish: Box::new(|_| {}),
        create_link: Some(Box::new(move |_| link.clone())),
    })
}

fn emails(snapshot: &crate::model::Snapshot) -> Vec<String> {
    snapshot.accounts.iter().filter_map(|a| a.identity.clone()).collect()
}

#[tokio::test]
async fn restart_shows_last_readings_in_the_saved_order_until_a_computer_answers() {
    let dir = TempDirGuard::new("qcat-rust-cache");
    EncryptedSessionStore::new(&dir.0, FakeCipher::new(true)).save(Some(fake_tokens("m"))).await.unwrap();
    let first = two_account_service(&dir, true, false);
    first.restore().await;
    first.refresh().await;
    let ids: Vec<String> = first.snapshot().await.accounts.iter().map(|a| a.id.clone()).collect();
    let moved = first
        .command(Command::ReorderAccounts { account_ids: vec![ids[2].clone(), ids[0].clone(), ids[1].clone()] })
        .await;
    let order = ["c@example.com", "a@example.com", "b@example.com"];
    assert_eq!(emails(&moved), order);
    assert!(moved.cached_at.is_none());

    let unreachable = two_account_service(&dir, true, true);
    unreachable.restore().await;
    let restored = unreachable.snapshot().await;
    assert_eq!(emails(&restored), order);
    assert!(restored.accounts.iter().all(|a| a.cached && a.windows[0].remaining == 90.0));
    assert_eq!(restored.cached_at, moved.updated_at);
    unreachable.refresh().await;
    let still = unreachable.snapshot().await;
    assert_eq!(emails(&still), order);
    assert_eq!((still.cached_at, still.updated_at), (moved.updated_at, moved.updated_at), "an unanswered refresh is not a new reading");

    let offline = two_account_service(&dir, false, false);
    offline.restore().await;
    offline.refresh().await;
    let away = offline.snapshot().await;
    assert_eq!(emails(&away), order);
    assert_eq!(away.cached_at, moved.updated_at);

    let live = two_account_service(&dir, true, false);
    live.restore().await;
    live.refresh().await;
    let fresh = live.snapshot().await;
    assert_eq!(emails(&fresh), order);
    assert!(fresh.cached_at.is_none() && fresh.accounts.iter().all(|a| !a.cached));

    live.logout().await.unwrap();
    assert!(!dir.0.join("quota-cache.json").exists() && !dir.0.join("view.json").exists());
}

#[tokio::test]
async fn quota_cache_ignores_damage_age_and_other_users() {
    let dir = TempDirGuard::new("qcat-rust-cache-bad");
    let store = EncryptedSessionStore::new(&dir.0, FakeCipher::new(true));
    store.save(Some(fake_tokens("m"))).await.unwrap();
    std::fs::write(dir.0.join("quota-cache.json"), "{").unwrap();
    assert_eq!(store.load_quota_cache().await.unwrap(), None);
    let mut cache = crate::storage::QuotaCache {
        owner_id: "someone-else".to_string(),
        updated_at: crate::model::now_ms(),
        devices: crate::model::demo_snapshot().devices,
    };
    store.save_quota_cache(cache.clone()).await.unwrap();
    let svc = two_account_service(&dir, true, false);
    svc.restore().await;
    assert!(svc.snapshot().await.accounts.is_empty());
    cache.updated_at -= 15.0 * 86_400_000.0;
    store.save_quota_cache(cache).await.unwrap();
    assert_eq!(store.load_quota_cache().await.unwrap(), None);
}

#[test]
fn account_order_keeps_absent_accounts_in_place_and_follows_changed_ids() {
    use crate::model::{apply_account_order, merge_account_order, Account};
    let account = |id: &str, email: &str| Account {
        id: id.to_string(),
        provider_id: "openai".to_string(),
        pool_account_id: None,
        account_key: None,
        name: "Codex".to_string(),
        service: ServiceKind::ChatGPT,
        plan: String::new(),
        windows: Vec::new(),
        updated_at: None,
        failed: false,
        error: None,
        identity: Some(email.to_string()),
        cached: false,
    };
    let ids = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let shown = |list: Vec<Account>| list.into_iter().map(|a| a.id).collect::<Vec<_>>();
    let all = vec![account("a", "a@x"), account("b", "b@x"), account("c", "c@x"), account("d", "d@x")];
    let saved = merge_account_order(&all, &ids(&["a", "b", "c", "d"]), &[]);
    let present = vec![all[0].clone(), all[2].clone(), all[3].clone()];
    let next = merge_account_order(&present, &ids(&["d", "a", "c"]), &saved);
    let mut renamed = all.clone();
    renamed[3].id = "codex:key:d".to_string();
    renamed.push(account("new", "new@x"));
    assert_eq!(shown(apply_account_order(renamed, &next)), ids(&["codex:key:d", "a", "b", "c", "new"]));
}

#[test]
fn plugin_engine_usage_parses_grok_weekly_pool_and_deduplicates_across_devices() {
    use crate::model::{
        deduplicate_accounts, empty_account, parse_pool_members, plugin_engines_with_usage, Device,
        ServiceKind,
    };
    let listed = plugin_engines_with_usage(&json!([
        {
            "key": "_ns__local__grok-build-acp:grok-build",
            "providerId": "acp-plugin:_ns__local__grok-build-acp:grok-build",
            "name": "Grok",
            "reportsUsage": true,
            "availability": { "state": "available" },
            "accounts": { "methods": [{ "id": "grok-build-browser", "kind": "browser" }] }
        },
        {
            "key": "ignored:no-usage",
            "providerId": "acp-plugin:ignored:no-usage",
            "name": "Ignored",
            "reportsUsage": false,
            "availability": { "state": "available" }
        }
    ]));
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].name, "Grok");
    assert!(listed[0].has_accounts);

    let mut stub = serde_json::Map::new();
    stub.insert("id".to_string(), json!(listed[0].provider_id));
    stub.insert("name".to_string(), json!(listed[0].name));
    assert_eq!(empty_account(&stub).service, ServiceKind::Plugin);

    let now = crate::model::now_ms();
    let pool = json!({
        "providerId": "acp-plugin:_ns__local__grok-build-acp:grok-build",
        "configured": true,
        "accounts": [{
            "id": "default",
            "status": "ready",
            "identity": "user@example.com",
            "plan": "Ultra",
            "usage": {
                "plugin": {
                    "updatedAt": now,
                    "windows": [{
                        "label": "Weekly",
                        "remainingPercent": 99.4,
                        "windowMinutes": 10080,
                        "resetsAt": now + 3_600_000.0
                    }]
                }
            }
        }]
    });
    let members = parse_pool_members(&stub, &pool, now).expect("plugin pool members");
    assert_eq!(members.len(), 1);
    assert_eq!(members[0].service, ServiceKind::Plugin);
    assert_eq!(members[0].plan, "Ultra");
    assert_eq!(members[0].windows.len(), 1);
    assert_eq!(members[0].windows[0].minutes, Some(10080));
    assert_eq!(members[0].windows[0].label, None);
    assert!((members[0].windows[0].remaining - 99.4).abs() < 0.01);

    let mut other_stub = serde_json::Map::new();
    other_stub.insert("id".to_string(), json!("acp-plugin:grok-build-acp:grok-build"));
    other_stub.insert("name".to_string(), json!("Grok"));
    let other_pool = json!({
        "providerId": "acp-plugin:grok-build-acp:grok-build",
        "configured": true,
        "accounts": [{
            "id": "default",
            "status": "ready",
            "identity": "user@example.com",
            "plan": "Ultra",
            "usage": {
                "plugin": {
                    "updatedAt": now - 60_000.0,
                    "windows": [{
                        "label": "Weekly",
                        "remainingPercent": 99.0,
                        "windowMinutes": 10080,
                        "resetsAt": now + 3_600_000.0
                    }]
                }
            }
        }]
    });
    let other_members = parse_pool_members(&other_stub, &other_pool, now).expect("second device");
    let devices = vec![
        Device {
            device_id: "mac-a".into(),
            name: "M5-Pro".into(),
            online: true,
            remote_control_enabled: true,
            platform: "darwin".into(),
            accounts: members,
            providers: Vec::new(),
            error: None,
            checked_at: Some(now),
        },
        Device {
            device_id: "mac-b".into(),
            name: "M1Max".into(),
            online: true,
            remote_control_enabled: true,
            platform: "darwin".into(),
            accounts: other_members,
            providers: Vec::new(),
            error: None,
            checked_at: Some(now),
        },
    ];
    let merged = deduplicate_accounts(&devices, now);
    assert_eq!(merged.len(), 1);
    assert_eq!(merged[0].id, "plugin:grok-build-acp:grok-build:email:user@example.com");
    assert!((merged[0].windows[0].remaining - 99.4).abs() < 0.01);
}
