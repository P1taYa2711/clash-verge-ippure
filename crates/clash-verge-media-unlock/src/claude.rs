use reqwest::{Client, StatusCode};

use crate::utils::get_trace_location;

use super::UnlockItem;

pub(crate) const CLAUDE_NAME: &str = "Claude";

const BLOCKED_CODES: &[&str] = &["AF", "BY", "CN", "CU", "HK", "IR", "KP", "MO", "RU", "SY"];

pub(super) async fn check_claude(client: &Client) -> UnlockItem {
    if let Some(code) = get_trace_location(client, "https://claude.ai/cdn-cgi/trace")
        .await
        .map(|code| code.trim().to_ascii_uppercase())
        .filter(|code| !code.is_empty())
    {
        let status = if BLOCKED_CODES.contains(&code.as_str()) {
            "No"
        } else {
            "Yes"
        };
        return UnlockItem::checked_region(CLAUDE_NAME, status, &code);
    }

    let Ok(response) = client.get("https://claude.ai/login").send().await else {
        return UnlockItem::checked(CLAUDE_NAME, "Failed", None);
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
