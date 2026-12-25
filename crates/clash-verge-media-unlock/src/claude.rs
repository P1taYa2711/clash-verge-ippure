use reqwest::{Client, StatusCode};

use crate::utils::{STATUS_FAILED_TLS, classify_request_error, get_trace_location_checked};

use super::UnlockItem;

pub(crate) const CLAUDE_NAME: &str = "Claude";

const BLOCKED_CODES: &[&str] = &["AF", "BY", "CN", "CU", "HK", "IR", "KP", "MO", "RU", "SY"];

pub(super) async fn check_claude(client: &Client) -> UnlockItem {
    match get_trace_location_checked(client, "https://claude.ai/cdn-cgi/trace").await {
        Ok(Some(code)) => {
            let normalized = code.trim().to_ascii_uppercase();
            if !normalized.is_empty() {
                let status = if BLOCKED_CODES.contains(&normalized.as_str()) {
                    "No"
                } else {
                    "Yes"
                };
                return UnlockItem::checked_region(CLAUDE_NAME, status, &normalized);
            }
        }
        Err(STATUS_FAILED_TLS) => {
            return UnlockItem::checked(CLAUDE_NAME, STATUS_FAILED_TLS, None);
        }
        Ok(None) | Err(_) => {}
    }

    let response = match client.get("https://claude.ai/login").send().await {
        Ok(response) => response,
        Err(error) => return UnlockItem::checked(CLAUDE_NAME, classify_request_error(&error, "Failed"), None),
    };

    let status = response.status();
    let cf_mitigated = response
        .headers()
        .get("cf-mitigated")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let body = response.text().await.unwrap_or_default();

    UnlockItem::checked(
        CLAUDE_NAME,
        classify_login_fallback(status, cf_mitigated.as_deref(), &body),
        None,
    )
}

pub(crate) fn classify_login_fallback(status: StatusCode, cf_mitigated: Option<&str>, body: &str) -> &'static str {
    let lower = body.to_ascii_lowercase();
    if lower.contains("app unavailable") || lower.contains("not available in your country") {
        return "No";
    }
    if cf_mitigated.is_some_and(|val| val.eq_ignore_ascii_case("challenge"))
        || (matches!(status, StatusCode::FORBIDDEN | StatusCode::SERVICE_UNAVAILABLE)
            && (lower.contains("just a moment") || lower.contains("attention required")))
    {
        return "Risky";
    }
    if matches!(
        status,
        StatusCode::FORBIDDEN | StatusCode::UNAVAILABLE_FOR_LEGAL_REASONS
    ) {
        return "No";
    }
    if status.is_success() { "Yes" } else { "Failed" }
}
