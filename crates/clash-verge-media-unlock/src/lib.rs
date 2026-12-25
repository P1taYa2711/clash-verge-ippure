use std::time::Duration;

use reqwest::Client;
use tokio::task::JoinSet;

use clash_verge_logging::{Type, logging};

mod antigravity;
mod chatgpt;
mod claude;
mod custom;
mod gemini;
mod pornhub;
mod telegram;
mod types;
mod utils;
mod youtube;

pub use custom::check_custom_unlock_item;
pub use types::UnlockItem;
pub use utils::STATUS_FAILED_TLS;

const UNLOCK_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

/// Builds the shared HTTP client for unlock checks with strict TLS certificate
/// and hostname verification enabled.
pub fn unlock_client_builder() -> reqwest::ClientBuilder {
    Client::builder()
        .use_rustls_tls()
        .http1_only()
        .user_agent(UNLOCK_USER_AGENT)
        .tcp_keepalive(Duration::from_secs(60))
        .cookie_store(true)
}

const MAX_CONCURRENT_CHECKS: usize = 4;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum UnlockCheck {
    Gemini,
    Antigravity,
    ChatGpt,
    Claude,
    YouTube,
    Telegram,
    Pornhub,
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
    ];

    fn from_name(name: &str) -> Option<Self> {
        Self::ALL
            .iter()
            .copied()
            .find(|check| check.name().eq_ignore_ascii_case(name.trim()))
    }

    fn order_index(name: &str) -> usize {
        Self::ALL
            .iter()
            .position(|check| check.name() == name)
            .unwrap_or(Self::ALL.len())
    }

    const fn name(self) -> &'static str {
        match self {
            Self::Gemini => gemini::GEMINI_NAME,
            Self::Antigravity => antigravity::ANTIGRAVITY_NAME,
            Self::ChatGpt => chatgpt::CHATGPT_NAME,
            Self::Claude => claude::CLAUDE_NAME,
            Self::YouTube => youtube::YOUTUBE_NAME,
            Self::Telegram => telegram::TELEGRAM_NAME,
            Self::Pornhub => pornhub::PORNHUB_NAME,
        }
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
        }
    }

    async fn check_with_timeout(self, client: &Client) -> UnlockItem {
        tokio::time::timeout(Duration::from_secs(15), self.check(client))
            .await
            .unwrap_or_else(|_| UnlockItem::checked(self.name(), "Failed", None))
    }
}

pub fn default_unlock_items() -> Vec<UnlockItem> {
    UnlockCheck::ALL
        .iter()
        .map(|check| UnlockItem::pending(check.name()))
        .collect()
}

pub async fn check_media_unlock<F>(client: &Client, on_complete: F) -> Vec<UnlockItem>
where
    F: Fn(&UnlockItem) + Send,
{
    let mut tasks = JoinSet::new();
    let mut checks = UnlockCheck::ALL.iter().copied();
    let spawn = |tasks: &mut JoinSet<UnlockItem>, check: UnlockCheck| {
        let client = client.clone();
        tasks.spawn(async move { check.check_with_timeout(&client).await });
    };

    for check in checks.by_ref().take(MAX_CONCURRENT_CHECKS) {
        spawn(&mut tasks, check);
    }

    let mut results = Vec::new();
    while let Some(res) = tasks.join_next().await {
        match res {
            Ok(item) => {
                on_complete(&item);
                results.push(item);
            }
            Err(e) => logging!(error, Type::Network, "任务执行失败: {e}"),
        }

        if let Some(check) = checks.next() {
            spawn(&mut tasks, check);
        }
    }

    results.sort_by_key(|item| UnlockCheck::order_index(&item.name));
    results
}

pub async fn check_media_unlock_item(client: &Client, name: &str) -> Result<UnlockItem, String> {
    let check = UnlockCheck::from_name(name).ok_or_else(|| format!("未知的检测项目: {name}"))?;

    Ok(check.check_with_timeout(client).await)
}

#[cfg(test)]
mod tests {
    use reqwest::StatusCode;

    use super::{antigravity, chatgpt, claude, custom, default_unlock_items, pornhub, telegram, youtube};

    #[test]
    fn default_items_match_expected_targets_in_order() {
        let names: Vec<String> = default_unlock_items().into_iter().map(|item| item.name).collect();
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
            ]
        );
    }

    #[test]
    fn custom_target_validation_accepts_domains_and_rejects_invalid_schemes() {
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
    fn custom_response_classification_distinguishes_yes_no_risky_and_geo_block() {
        assert_eq!(
            custom::classify_custom_response(StatusCode::OK, None, "<html>Hello</html>"),
            "Yes"
        );
        assert_eq!(
            custom::classify_custom_response(StatusCode::FORBIDDEN, Some("challenge"), "Just a moment..."),
            "Risky"
        );
        assert_eq!(
            custom::classify_custom_response(StatusCode::FORBIDDEN, None, "Access denied"),
            "No"
        );
        assert_eq!(
            custom::classify_custom_response(StatusCode::OK, None, "This service is not available in your country"),
            "Unsupported Country/Region"
        );
        assert_eq!(
            custom::classify_custom_response(StatusCode::INTERNAL_SERVER_ERROR, None, "err"),
            "Failed"
        );
    }

    #[test]
    fn builtin_response_classifiers_handle_expected_states() {
        assert_eq!(
            antigravity::classify_response(StatusCode::OK, "<title>Google Antigravity</title>"),
            "Yes"
        );
        assert_eq!(
            antigravity::classify_response(StatusCode::OK, "Sorry, not available in your country"),
            "No"
        );
        assert_eq!(chatgpt::classify_chatgpt(Some(r#"{"ok":true}"#), Some("US")), "Yes");
        assert_eq!(
            chatgpt::classify_chatgpt(Some("unsupported_country"), Some("HK")),
            "Unsupported Country/Region"
        );
        assert_eq!(chatgpt::classify_chatgpt(None, Some("US")), "Yes");
        assert_eq!(
            claude::classify_login_fallback(StatusCode::FORBIDDEN, Some("challenge"), ""),
            "Risky"
        );
        assert_eq!(
            youtube::determine_status(StatusCode::OK, "<html>ytcfg YouTube</html>"),
            "Yes"
        );
        assert_eq!(
            telegram::classify_response(StatusCode::OK, "<html>Telegram Web</html>"),
            "Yes"
        );
        assert_eq!(
            pornhub::classify_response(StatusCode::OK, "Access to Pornhub has been disabled"),
            "Unsupported Country/Region"
        );
        assert_eq!(
            pornhub::classify_response(StatusCode::OK, "<html>Pornhub</html>"),
            "Yes"
        );
    }

    fn spawn_mock_http_server(raw_response: &'static str) -> String {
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
    async fn custom_unlock_item_handles_live_http_responses() {
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        let ok_url =
            spawn_mock_http_server("HTTP/1.1 200 OK\r\nContent-Length: 14\r\nConnection: close\r\n\r\n<html>OK</html>");
        let ok_res = super::check_custom_unlock_item(&client, "MockOK", &ok_url)
            .await
            .unwrap();
        assert_eq!(ok_res.name, "MockOK");
        assert_eq!(ok_res.status, "Yes");
        assert!(ok_res.check_time.is_some());

        let forbidden_url =
            spawn_mock_http_server("HTTP/1.1 403 Forbidden\r\nContent-Length: 6\r\nConnection: close\r\n\r\nDenied");
        let forbidden_res = super::check_custom_unlock_item(&client, "MockDeny", &forbidden_url)
            .await
            .unwrap();
        assert_eq!(forbidden_res.status, "No");

        let cf_url = spawn_mock_http_server(
            "HTTP/1.1 403 Forbidden\r\ncf-mitigated: challenge\r\nContent-Length: 16\r\nConnection: close\r\n\r\nJust a moment...",
        );
        let cf_res = super::check_custom_unlock_item(&client, "MockCF", &cf_url)
            .await
            .unwrap();
        assert_eq!(cf_res.status, "Risky");

        let geo_url = spawn_mock_http_server(
            "HTTP/1.1 200 OK\r\nContent-Length: 31\r\nConnection: close\r\n\r\nNot available in your country!!",
        );
        let geo_res = super::check_custom_unlock_item(&client, "MockGeo", &geo_url)
            .await
            .unwrap();
        assert_eq!(geo_res.status, "Unsupported Country/Region");
    }
}
