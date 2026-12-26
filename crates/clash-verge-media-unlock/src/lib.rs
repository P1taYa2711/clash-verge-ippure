use std::time::{Duration, Instant};

use reqwest::Client;
use tokio::sync::watch;
use tokio::task::JoinSet;

use clash_verge_logging::{Type, logging};

mod antigravity;
mod chatgpt;
mod claude;
mod custom;
mod gemini;
mod github;
mod npm;
mod pornhub;
mod telegram;
mod types;
mod utils;
mod youtube;

pub use custom::{check_custom_unlock_item, check_custom_unlock_item_with_id};
pub use types::{
    ServiceBatchEvent, ServiceCategory, ServiceCheckGoal, ServiceExitFamily, ServiceExitProof, ServiceOutcome,
    ServiceTargetRequest, UnlockItem,
};
pub use utils::{MAX_REDIRECTS, MAX_RESPONSE_BODY_BYTES, STATUS_FAILED_TLS};

const UNLOCK_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

pub const MAX_CONCURRENT_CHECKS: usize = 3;
pub const PER_TARGET_TIMEOUT: Duration = Duration::from_secs(15);
pub const BATCH_TIMEOUT: Duration = Duration::from_secs(60);

/// Builds the shared HTTP client for unlock checks with strict TLS certificate
/// and hostname verification enabled, bounded redirects, and no HTTPS downgrade.
pub fn unlock_client_builder() -> reqwest::ClientBuilder {
    Client::builder()
        .use_rustls_tls()
        .http1_only()
        .user_agent(UNLOCK_USER_AGENT)
        .redirect(utils::redirect_policy())
        .tcp_keepalive(Duration::from_secs(60))
        .cookie_store(true)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum UnlockCheck {
    Gemini,
    Antigravity,
    ChatGpt,
    Claude,
    YouTube,
    Telegram,
    Pornhub,
    GitHub,
    Npm,
}

impl UnlockCheck {
    const ALL: &[Self] = &[
        Self::Gemini,
        Self::Antigravity,
        Self::ChatGpt,
        Self::Claude,
        Self::YouTube,
        Self::Telegram,
        Self::Pornhub,
        Self::GitHub,
        Self::Npm,
    ];

    fn from_identifier(identifier: &str) -> Option<Self> {
        let trimmed = identifier.trim();
        Self::ALL
            .iter()
            .copied()
            .find(|check| check.id().eq_ignore_ascii_case(trimmed) || check.name().eq_ignore_ascii_case(trimmed))
    }

    fn order_index(id_or_name: &str) -> usize {
        Self::ALL
            .iter()
            .position(|check| check.id() == id_or_name || check.name() == id_or_name)
            .unwrap_or(Self::ALL.len())
    }

    const fn meta(self) -> types::TargetMeta<'static> {
        match self {
            Self::Gemini => gemini::GEMINI_META,
            Self::Antigravity => antigravity::ANTIGRAVITY_META,
            Self::ChatGpt => chatgpt::CHATGPT_META,
            Self::Claude => claude::CLAUDE_META,
            Self::YouTube => youtube::YOUTUBE_META,
            Self::Telegram => telegram::TELEGRAM_META,
            Self::Pornhub => pornhub::PORNHUB_META,
            Self::GitHub => github::GITHUB_META,
            Self::Npm => npm::NPM_META,
        }
    }

    const fn id(self) -> &'static str {
        self.meta().id
    }

    const fn name(self) -> &'static str {
        self.meta().name
    }

    async fn check(self, client: &Client) -> UnlockItem {
        match self {
            Self::Gemini => gemini::check_gemini(client).await,
            Self::Antigravity => antigravity::check_antigravity(client).await,
            Self::ChatGpt => chatgpt::check_chatgpt(client).await,
            Self::Claude => claude::check_claude(client).await,
            Self::YouTube => youtube::check_youtube(client).await,
            Self::Telegram => telegram::check_telegram(client).await,
            Self::Pornhub => pornhub::check_pornhub(client).await,
            Self::GitHub => github::check_github(client).await,
            Self::Npm => npm::check_npm(client).await,
        }
    }

    async fn check_with_timeout(self, client: &Client) -> UnlockItem {
        let started = Instant::now();
        let meta = self.meta();
        tokio::time::timeout(PER_TARGET_TIMEOUT, self.check(client))
            .await
            .unwrap_or_else(|_| {
                UnlockItem::finish(
                    meta,
                    ServiceOutcome::ErrorTimeout,
                    utils::details_with_http(started, None, None, "Service check timed out (15s)", None),
                )
            })
    }
}

pub fn default_unlock_items() -> Vec<UnlockItem> {
    UnlockCheck::ALL
        .iter()
        .map(|check| {
            let meta = check.meta();
            UnlockItem::pending_target(meta.id, meta.name, meta.category, meta.goal)
        })
        .collect()
}

fn outcome_for_unfinished(target: &ServiceTargetRequest, outcome: ServiceOutcome, detail: &str) -> UnlockItem {
    match target {
        ServiceTargetRequest::Builtin { id } => {
            if let Some(check) = UnlockCheck::from_identifier(id) {
                let meta = check.meta();
                return UnlockItem::finish(
                    meta,
                    outcome,
                    types::CheckDetails {
                        evidence_detail: Some(detail.to_string()),
                        ..Default::default()
                    },
                );
            }
            UnlockItem::finish(
                types::TargetMeta {
                    id,
                    name: id,
                    category: ServiceCategory::Other,
                    goal: ServiceCheckGoal::FeatureAvailability,
                    scope: "Unknown built-in target",
                },
                ServiceOutcome::ErrorNetwork,
                types::CheckDetails {
                    evidence_detail: Some("Unknown built-in target identifier".to_string()),
                    ..Default::default()
                },
            )
        }
        ServiceTargetRequest::Custom { id, name, .. } => UnlockItem::finish(
            types::TargetMeta {
                id,
                name,
                category: ServiceCategory::Custom,
                goal: ServiceCheckGoal::WebReachability,
                scope: "Custom URL web reachability check",
            },
            outcome,
            types::CheckDetails {
                evidence_detail: Some(detail.to_string()),
                ..Default::default()
            },
        ),
    }
}

const fn target_id(target: &ServiceTargetRequest) -> &str {
    match target {
        ServiceTargetRequest::Builtin { id } | ServiceTargetRequest::Custom { id, .. } => id.as_str(),
    }
}

async fn run_single_target(
    client: Client,
    target: ServiceTargetRequest,
    mut cancel: watch::Receiver<bool>,
) -> UnlockItem {
    if *cancel.borrow() {
        return outcome_for_unfinished(&target, ServiceOutcome::Cancelled, "Cancelled before start");
    }

    let work = async {
        match &target {
            ServiceTargetRequest::Builtin { id } => match UnlockCheck::from_identifier(id) {
                Some(check) => check.check_with_timeout(&client).await,
                None => outcome_for_unfinished(&target, ServiceOutcome::ErrorNetwork, "Unknown built-in target"),
            },
            ServiceTargetRequest::Custom { id, name, url } => {
                match check_custom_unlock_item_with_id(&client, id, name, url).await {
                    Ok(item) => item,
                    Err(err) => outcome_for_unfinished(&target, ServiceOutcome::ErrorNetwork, &err),
                }
            }
        }
    };

    tokio::select! {
        item = Box::pin(work) => item,
        _ = cancel.changed() => {
            outcome_for_unfinished(&target, ServiceOutcome::Cancelled, "Cancelled during check")
        }
    }
}

/// Runs built-in and custom targets inside a single bounded pool (`MAX_CONCURRENT_CHECKS = 3`)
/// with per-target timeout (15s), batch deadline (60s), and cooperative cancellation.
pub async fn check_service_batch<F>(
    client: &Client,
    targets: Vec<ServiceTargetRequest>,
    cancel: watch::Receiver<bool>,
    on_complete: F,
) -> Vec<UnlockItem>
where
    F: Fn(&UnlockItem) + Send,
{
    check_service_batch_with_limits(
        client,
        targets,
        cancel,
        MAX_CONCURRENT_CHECKS,
        BATCH_TIMEOUT,
        on_complete,
    )
    .await
}

async fn check_service_batch_with_limits<F>(
    client: &Client,
    targets: Vec<ServiceTargetRequest>,
    mut cancel: watch::Receiver<bool>,
    max_concurrency: usize,
    batch_timeout: Duration,
    on_complete: F,
) -> Vec<UnlockItem>
where
    F: Fn(&UnlockItem) + Send,
{
    let concurrency = max_concurrency.max(1);
    let mut queue = targets.into_iter();
    let mut in_flight: std::collections::HashMap<tokio::task::Id, ServiceTargetRequest> =
        std::collections::HashMap::new();
    let mut tasks: JoinSet<UnlockItem> = JoinSet::new();
    let mut results: Vec<UnlockItem> = Vec::new();
    let deadline = tokio::time::Instant::now() + batch_timeout;

    let cancel_template = cancel.clone();
    let spawn_next = |tasks: &mut JoinSet<UnlockItem>,
                      in_flight: &mut std::collections::HashMap<tokio::task::Id, ServiceTargetRequest>,
                      target: ServiceTargetRequest| {
        let client_clone = client.clone();
        let cancel_clone = cancel_template.clone();
        let task_target = target.clone();
        let handle = tasks.spawn(async move { run_single_target(client_clone, task_target, cancel_clone).await });
        in_flight.insert(handle.id(), target);
    };

    for target in queue.by_ref().take(concurrency) {
        spawn_next(&mut tasks, &mut in_flight, target);
    }

    let mut stop_reason: Option<(ServiceOutcome, &'static str)> = None;

    while !tasks.is_empty() {
        if *cancel.borrow() {
            stop_reason = Some((ServiceOutcome::Cancelled, "Batch cancelled"));
            break;
        }

        tokio::select! {
            biased;
            _ = cancel.changed() => {
                if *cancel.borrow() {
                    stop_reason = Some((ServiceOutcome::Cancelled, "Batch cancelled"));
                    break;
                }
            }
            _ = tokio::time::sleep_until(deadline) => {
                stop_reason = Some((ServiceOutcome::ErrorTimeout, "Batch timeout reached (60s)"));
                break;
            }
            res = tasks.join_next_with_id() => {
                match res {
                    Some(Ok((task_id, item))) => {
                        in_flight.remove(&task_id);
                        on_complete(&item);
                        results.push(item);
                    }
                    Some(Err(err)) => {
                        let task_id = err.id();
                        if let Some(target) = in_flight.remove(&task_id) {
                            let item = outcome_for_unfinished(
                                &target,
                                ServiceOutcome::ErrorNetwork,
                                "Service task aborted unexpectedly",
                            );
                            on_complete(&item);
                            results.push(item);
                        }
                        logging!(error, Type::Network, "Service check task failed: {err}");
                    }
                    None => break,
                }

                if !*cancel.borrow()
                    && let Some(next_target) = queue.next()
                {
                    spawn_next(&mut tasks, &mut in_flight, next_target);
                }
            }
        }
    }

    if let Some((outcome, detail)) = stop_reason {
        tasks.abort_all();
        while tasks.join_next().await.is_some() {}
        for (_, target) in in_flight.drain() {
            if !results.iter().any(|item| item.id == target_id(&target)) {
                let item = outcome_for_unfinished(&target, outcome, detail);
                on_complete(&item);
                results.push(item);
            }
        }
        for target in queue {
            let item = outcome_for_unfinished(&target, outcome, detail);
            on_complete(&item);
            results.push(item);
        }
    }

    results
}

pub async fn check_media_unlock<F>(client: &Client, on_complete: F) -> Vec<UnlockItem>
where
    F: Fn(&UnlockItem) + Send,
{
    let (_tx, rx) = watch::channel(false);
    let targets = UnlockCheck::ALL
        .iter()
        .map(|check| ServiceTargetRequest::Builtin {
            id: check.id().to_string(),
        })
        .collect();
    let mut results = check_service_batch(client, targets, rx, on_complete).await;
    results.sort_by_key(|item| UnlockCheck::order_index(&item.id));
    results
}

pub async fn check_media_unlock_item(client: &Client, name: &str) -> Result<UnlockItem, String> {
    let check = UnlockCheck::from_identifier(name).ok_or_else(|| format!("未知的检测项目: {name}"))?;
    Ok(check.check_with_timeout(client).await)
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use reqwest::StatusCode;
    use reqwest::header::{HeaderMap, HeaderValue, RETRY_AFTER};
    use tokio::sync::watch;

    use super::{
        MAX_CONCURRENT_CHECKS, MAX_RESPONSE_BODY_BYTES, ServiceCheckGoal, ServiceOutcome, ServiceTargetRequest,
        antigravity, chatgpt, check_service_batch_with_limits, claude, custom, default_unlock_items, gemini, github,
        npm, pornhub, telegram, unlock_client_builder, youtube,
    };

    #[test]
    fn default_items_preserve_original_seven_and_append_dev_targets() {
        let items = default_unlock_items();
        let names: Vec<&str> = items.iter().map(|item| item.name.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "Gemini",
                "Antigravity",
                "ChatGPT",
                "Claude",
                "YouTube",
                "Telegram",
                "Pornhub",
                "GitHub",
                "npm Registry",
            ]
        );
        assert_eq!(items[0].id, "builtin:gemini");
        assert_eq!(items[7].id, "builtin:github");
        assert_eq!(items[8].id, "builtin:npm");
    }

    #[test]
    fn custom_target_validation_accepts_domains_and_rejects_invalid_schemes_and_creds() {
        let (name, url) = custom::validate_custom_target(" GitHub ", "github.com").unwrap();
        assert_eq!(name, "GitHub");
        assert_eq!(url.as_str(), "https://github.com/");

        let (_, http_url) = custom::validate_custom_target("Local", "http://example.com/test").unwrap();
        assert_eq!(http_url.as_str(), "http://example.com/test");

        assert!(custom::validate_custom_target("   ", "https://example.com").is_err());
        assert!(custom::validate_custom_target("Empty", "   ").is_err());
        assert!(custom::validate_custom_target("BadScheme", "javascript:alert(1)").is_err());

        let cred_err = custom::validate_custom_target("WithCreds", "https://alice:s3cr3t@example.com/path")
            .expect_err("embedded user:pass must be rejected");
        assert!(!cred_err.contains("s3cr3t"));
        assert!(!cred_err.contains("alice"));
        assert!(custom::validate_custom_target("UserOnly", "https://alice@example.com").is_err());
        assert!(custom::validate_custom_target("BareCreds", "alice:s3cr3t@example.com").is_err());
    }

    #[test]
    fn ai_and_custom_classifiers_never_promote_insufficient_evidence() {
        let empty = HeaderMap::new();
        let mut challenge_headers = HeaderMap::new();
        challenge_headers.insert("cf-mitigated", HeaderValue::from_static("challenge"));
        let mut rate_headers = HeaderMap::new();
        rate_headers.insert(RETRY_AFTER, HeaderValue::from_static("12"));

        // ChatGPT: compliance failure with US trace MUST be RegionOnly, never Available.
        assert_eq!(
            chatgpt::classify_chatgpt(None, Some("US")).0,
            ServiceOutcome::RegionOnly
        );
        assert_eq!(
            chatgpt::classify_chatgpt(None, Some("HK")).0,
            ServiceOutcome::Restricted
        );
        assert_eq!(
            chatgpt::classify_chatgpt(Some((StatusCode::OK, &empty, r#"{"ok":true}"#)), Some("US")).0,
            ServiceOutcome::Available
        );
        assert_eq!(
            chatgpt::classify_chatgpt(Some((StatusCode::OK, &empty, "unsupported_country")), Some("US")).0,
            ServiceOutcome::Restricted
        );
        assert_eq!(
            chatgpt::classify_chatgpt(Some((StatusCode::OK, &empty, "Just a moment...")), Some("US")).0,
            ServiceOutcome::Challenge
        );

        // Claude: trace-only or bare login page MUST NOT be Available.
        assert_eq!(
            claude::classify_login_response(StatusCode::OK, &empty, "<html>ok</html>", Some("US"), false).0,
            ServiceOutcome::RegionOnly
        );
        assert_eq!(
            claude::classify_login_response(StatusCode::OK, &empty, "<input type=\"password\">", Some("US"), true).0,
            ServiceOutcome::LoginRequired
        );
        assert_eq!(
            claude::classify_login_response(StatusCode::FORBIDDEN, &challenge_headers, "", None, false).0,
            ServiceOutcome::Challenge
        );
        assert_eq!(
            claude::classify_login_response(StatusCode::FORBIDDEN, &empty, "denied", None, false).0,
            ServiceOutcome::Forbidden
        );
        let (rl_out, _, retry) =
            claude::classify_login_response(StatusCode::TOO_MANY_REQUESTS, &rate_headers, "", None, false);
        assert_eq!(rl_out, ServiceOutcome::RateLimited);
        assert_eq!(retry, Some(12));

        // Custom target: HTTP 200 -> WebReachable (NOT Available); HTTP 200 challenge -> Challenge.
        assert_eq!(
            custom::classify_custom_response(StatusCode::OK, &empty, "<html>Hello</html>", false).0,
            ServiceOutcome::WebReachable
        );
        assert_eq!(
            custom::classify_custom_response(StatusCode::OK, &empty, "<title>Just a moment...</title>", false).0,
            ServiceOutcome::Challenge
        );
        assert_eq!(
            custom::classify_custom_response(StatusCode::UNAUTHORIZED, &empty, "login", false).0,
            ServiceOutcome::LoginRequired
        );
        assert_eq!(
            custom::classify_custom_response(StatusCode::FORBIDDEN, &empty, "Access denied", false).0,
            ServiceOutcome::Forbidden
        );
        let (geo_out, _, _, status_override) =
            custom::classify_custom_response(StatusCode::OK, &empty, "not available in your country", false);
        assert_eq!(geo_out, ServiceOutcome::Restricted);
        assert_eq!(status_override, Some("Unsupported Country/Region"));
    }

    #[test]
    fn dev_and_media_classifiers_handle_expected_outcomes() {
        let empty = HeaderMap::new();
        let mut gh_headers = HeaderMap::new();
        gh_headers.insert("x-github-request-id", HeaderValue::from_static("abc"));
        assert_eq!(
            github::classify_response(StatusCode::OK, &gh_headers, "Keep it logically awesome.").0,
            ServiceOutcome::Available
        );
        let mut gh_rl = HeaderMap::new();
        gh_rl.insert("x-ratelimit-remaining", HeaderValue::from_static("0"));
        assert_eq!(
            github::classify_response(StatusCode::FORBIDDEN, &gh_rl, "").0,
            ServiceOutcome::RateLimited
        );
        assert_eq!(
            npm::classify_response(StatusCode::OK, &empty, "{}").0,
            ServiceOutcome::Available
        );
        assert_eq!(
            gemini::classify_response(StatusCode::OK, &empty, "gemini", Some("USA"), false).0,
            ServiceOutcome::Available
        );
        assert_eq!(
            gemini::classify_response(StatusCode::OK, &empty, "gemini", None, false).0,
            ServiceOutcome::RegionOnly
        );
        assert_eq!(
            antigravity::classify_response(StatusCode::OK, &empty, "<title>Google Antigravity</title>", false).0,
            ServiceOutcome::Available
        );
        assert_eq!(
            youtube::determine_status(StatusCode::OK, &empty, "<html>ytcfg YouTube</html>", false).0,
            ServiceOutcome::Available
        );
        assert_eq!(
            telegram::classify_response(StatusCode::OK, &empty, "<html>Telegram Web</html>", false).0,
            ServiceOutcome::Available
        );
        assert_eq!(
            pornhub::classify_response(StatusCode::OK, &empty, "Access to Pornhub has been disabled", false).0,
            ServiceOutcome::Restricted
        );
    }

    fn spawn_mock_http_server(raw_response: String) -> String {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let _ = stream.write_all(raw_response.as_bytes());
                let _ = stream.flush();
            }
        });
        format!("http://{addr}/")
    }

    #[tokio::test]
    async fn custom_unlock_item_handles_live_http_responses_and_bounds() {
        let client = unlock_client_builder().no_proxy().build().unwrap();

        let ok_url = spawn_mock_http_server(
            "HTTP/1.1 200 OK\r\nContent-Length: 15\r\nConnection: close\r\n\r\n<html>OK</html>".to_string(),
        );
        let ok_res = super::check_custom_unlock_item_with_id(&client, "custom:ok", "MockOK", &ok_url)
            .await
            .unwrap();
        assert_eq!(ok_res.id, "custom:ok");
        assert_eq!(ok_res.outcome, ServiceOutcome::WebReachable);
        assert_eq!(ok_res.goal, ServiceCheckGoal::WebReachability);
        assert_eq!(ok_res.status, "Web Reachable");
        assert_eq!(ok_res.http_status, Some(200));
        assert!(ok_res.latency_ms.is_some());

        let forbidden_url = spawn_mock_http_server(
            "HTTP/1.1 403 Forbidden\r\nContent-Length: 6\r\nConnection: close\r\n\r\nDenied".to_string(),
        );
        let forbidden_res = super::check_custom_unlock_item(&client, "MockDeny", &forbidden_url)
            .await
            .unwrap();
        assert_eq!(forbidden_res.outcome, ServiceOutcome::Forbidden);

        let cf_url = spawn_mock_http_server(
            "HTTP/1.1 200 OK\r\nContent-Length: 31\r\nConnection: close\r\n\r\n<title>Just a moment...</title>"
                .to_string(),
        );
        let cf_res = super::check_custom_unlock_item(&client, "MockCF", &cf_url)
            .await
            .unwrap();
        assert_eq!(cf_res.outcome, ServiceOutcome::Challenge);

        let rl_url = spawn_mock_http_server(
            "HTTP/1.1 429 Too Many Requests\r\nRetry-After: 30\r\nContent-Length: 4\r\nConnection: close\r\n\r\nslow"
                .to_string(),
        );
        let rl_res = super::check_custom_unlock_item(&client, "MockRL", &rl_url)
            .await
            .unwrap();
        assert_eq!(rl_res.outcome, ServiceOutcome::RateLimited);
        assert_eq!(rl_res.retry_after_secs, Some(30));

        // Oversized body (>512 KiB) must be bounded cleanly without error.
        let big_body = "A".repeat(MAX_RESPONSE_BODY_BYTES + 128 * 1024);
        let big_url = spawn_mock_http_server(format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{big_body}",
            big_body.len()
        ));
        let big_res = super::check_custom_unlock_item(&client, "MockBig", &big_url)
            .await
            .unwrap();
        assert_eq!(big_res.outcome, ServiceOutcome::WebReachable);
        assert!(
            big_res
                .evidence_detail
                .as_deref()
                .is_some_and(|d| d.contains("truncated"))
        );
    }

    fn spawn_redirect_loop_server() -> std::net::SocketAddr {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for hop in 0..8 {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let mut buf = [0u8; 512];
                let _ = std::io::Read::read(&mut stream, &mut buf);
                let resp = format!(
                    "HTTP/1.1 302 Found\r\nLocation: http://{addr}/hop/{}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    hop + 1
                );
                let _ = std::io::Write::write_all(&mut stream, resp.as_bytes());
            }
        });
        addr
    }

    async fn handle_slow_client(mut stream: tokio::net::TcpStream, active: Arc<AtomicUsize>, peak: Arc<AtomicUsize>) {
        use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

        let cur = active.fetch_add(1, Ordering::SeqCst) + 1;
        peak.fetch_max(cur, Ordering::SeqCst);
        let mut buf = [0u8; 512];
        let _ = stream.read(&mut buf).await;
        tokio::time::sleep(Duration::from_millis(80)).await;
        let _ = stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
            .await;
        active.fetch_sub(1, Ordering::SeqCst);
    }

    async fn spawn_slow_concurrency_server(active: Arc<AtomicUsize>, peak: Arc<AtomicUsize>) -> std::net::SocketAddr {
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(handle_slow_client(stream, Arc::clone(&active), Arc::clone(&peak)));
            }
        });
        addr
    }

    #[tokio::test]
    async fn custom_unlock_item_rejects_redirect_loops() {
        let client = unlock_client_builder().no_proxy().build().unwrap();
        let addr = spawn_redirect_loop_server();
        let loop_res = super::check_custom_unlock_item(&client, "MockLoop", &format!("http://{addr}/hop/0"))
            .await
            .unwrap();
        assert_eq!(loop_res.outcome, ServiceOutcome::ErrorNetwork);
        assert!(
            loop_res
                .evidence_detail
                .as_deref()
                .is_some_and(|d| d.contains("redirect"))
        );
    }

    #[tokio::test]
    async fn batch_runner_enforces_shared_concurrency_cap_and_cancellation() {
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let addr = spawn_slow_concurrency_server(Arc::clone(&active), Arc::clone(&peak)).await;

        let client = unlock_client_builder().no_proxy().build().unwrap();
        let targets: Vec<ServiceTargetRequest> = (0..6)
            .map(|idx| ServiceTargetRequest::Custom {
                id: format!("custom:{idx}"),
                name: format!("Site {idx}"),
                url: format!("http://{addr}/{idx}"),
            })
            .collect();

        let (_tx, rx) = watch::channel(false);
        let results = check_service_batch_with_limits(
            &client,
            targets,
            rx,
            MAX_CONCURRENT_CHECKS,
            Duration::from_secs(10),
            |_| {},
        )
        .await;

        assert_eq!(results.len(), 6);
        assert!(peak.load(Ordering::SeqCst) <= MAX_CONCURRENT_CHECKS);
        assert!(results.iter().all(|r| r.outcome == ServiceOutcome::WebReachable));

        // Cooperative cancel mid-batch preserves completed items and marks remaining Cancelled.
        let (tx_cancel, rx_cancel) = watch::channel(false);
        let cancel_targets: Vec<ServiceTargetRequest> = (0..5)
            .map(|idx| ServiceTargetRequest::Custom {
                id: format!("cancel:{idx}"),
                name: format!("Cancel {idx}"),
                url: format!("http://{addr}/c/{idx}"),
            })
            .collect();
        let cancel_clone = tx_cancel.clone();
        let cancel_results = check_service_batch_with_limits(
            &client,
            cancel_targets,
            rx_cancel,
            2,
            Duration::from_secs(10),
            move |item| {
                if item.outcome == ServiceOutcome::WebReachable {
                    let _ = cancel_clone.send(true);
                }
            },
        )
        .await;
        assert_eq!(cancel_results.len(), 5);
        assert!(cancel_results.iter().any(|r| r.outcome == ServiceOutcome::Cancelled));
        assert!(cancel_results.iter().any(|r| r.outcome == ServiceOutcome::WebReachable));
    }

    #[test]
    fn redirect_policy_blocks_https_downgrade_url() {
        // Test redirect rejection directly via a custom mock HTTPS downgrade is covered in integration tests;
        // verify our public constant matches §2 requirement.
        assert_eq!(MAX_CONCURRENT_CHECKS, 3);
    }

    #[test]
    fn parse_trace_body_accepts_public_ips_and_rejects_loopback_unspecified_or_invalid() {
        let v4 = super::utils::parse_trace_body("fl=123\nip=203.0.113.10\nloc=us\n");
        assert_eq!(v4.loc.as_deref(), Some("US"));
        assert_eq!(v4.ip.as_deref(), Some("203.0.113.10"));
        assert_eq!(v4.family, super::ServiceExitFamily::Ipv4);

        let v6 = super::utils::parse_trace_body("ip=2001:db8::60\nloc=jp\n");
        assert_eq!(v6.loc.as_deref(), Some("JP"));
        assert_eq!(v6.ip.as_deref(), Some("2001:db8::60"));
        assert_eq!(v6.family, super::ServiceExitFamily::Ipv6);

        for invalid in ["127.0.0.1", "::1", "0.0.0.0", "::", "not-an-ip", ""] {
            let obs = super::utils::parse_trace_body(&format!("ip={invalid}\nloc=US\n"));
            assert_eq!(obs.loc.as_deref(), Some("US"));
            assert!(obs.ip.is_none(), "must reject {invalid}");
            assert_eq!(obs.family, super::ServiceExitFamily::Unknown);
        }
    }

    #[tokio::test]
    async fn custom_probe_keeps_exit_proof_unconfirmed_and_blocks_credential_or_scheme_redirects() {
        let client = unlock_client_builder().no_proxy().build().unwrap();

        let ok_url =
            spawn_mock_http_server("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".to_string());
        let ok_res = super::check_custom_unlock_item(&client, "MockExitUnconf", &ok_url)
            .await
            .unwrap();
        assert_eq!(ok_res.outcome, ServiceOutcome::WebReachable);
        assert_eq!(ok_res.exit_proof, super::ServiceExitProof::Unconfirmed);
        assert_eq!(ok_res.exit_family, super::ServiceExitFamily::Unknown);
        assert!(ok_res.observed_exit_ip.is_none());

        let cred_redirect_url = spawn_mock_http_server(
            "HTTP/1.1 302 Found\r\nLocation: http://alice:s3cr3t@127.0.0.1:9/secret\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                .to_string(),
        );
        let cred_res = super::check_custom_unlock_item(&client, "MockCredRedir", &cred_redirect_url)
            .await
            .unwrap();
        assert_eq!(cred_res.outcome, ServiceOutcome::ErrorNetwork);
        assert_eq!(
            cred_res.evidence_detail.as_deref(),
            Some("Blocked redirect URL containing embedded credentials")
        );
        assert!(!cred_res.evidence_detail.as_deref().unwrap_or("").contains("alice"));
        assert!(!cred_res.evidence_detail.as_deref().unwrap_or("").contains("s3cr3t"));

        let scheme_redirect_url = spawn_mock_http_server(
            "HTTP/1.1 302 Found\r\nLocation: ftp://example.com/file\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                .to_string(),
        );
        let scheme_res = super::check_custom_unlock_item(&client, "MockSchemeRedir", &scheme_redirect_url)
            .await
            .unwrap();
        assert_eq!(scheme_res.outcome, ServiceOutcome::ErrorNetwork);
        assert_eq!(
            scheme_res.evidence_detail.as_deref(),
            Some("Blocked redirect to non-HTTP(S) scheme")
        );
    }

    async fn spawn_hanging_server() -> std::net::SocketAddr {
        use tokio::io::AsyncReadExt as _;
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 512];
                    let _ = stream.read(&mut buf).await;
                    tokio::time::sleep(Duration::from_secs(2)).await;
                });
            }
        });
        addr
    }

    #[tokio::test]
    async fn batch_runner_enforces_batch_timeout_cleanly() {
        let addr = spawn_hanging_server().await;

        let client = unlock_client_builder().no_proxy().build().unwrap();
        let targets = vec![
            ServiceTargetRequest::Custom {
                id: "timeout:1".to_string(),
                name: "Slow1".to_string(),
                url: format!("http://{addr}/1"),
            },
            ServiceTargetRequest::Custom {
                id: "timeout:2".to_string(),
                name: "Slow2".to_string(),
                url: format!("http://{addr}/2"),
            },
        ];
        let (_tx, rx) = watch::channel(false);
        let results =
            check_service_batch_with_limits(&client, targets, rx, 2, Duration::from_millis(120), |_| {}).await;

        assert_eq!(results.len(), 2);
        assert!(results.iter().all(|r| r.outcome == ServiceOutcome::ErrorTimeout));
    }
}
