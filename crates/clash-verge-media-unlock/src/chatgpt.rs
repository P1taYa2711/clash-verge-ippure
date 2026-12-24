use reqwest::Client;

use crate::utils::{get_text, get_trace_location};

use super::UnlockItem;

pub(crate) const CHATGPT_NAME: &str = "ChatGPT";
const BLOCKED_CODES: &[&str] = &["AF", "BY", "CN", "CU", "HK", "IR", "KP", "MO", "RU", "SY", "VE"];

pub(super) async fn check_chatgpt(client: &Client) -> UnlockItem {
    let trace_code = match get_trace_location(client, "https://chatgpt.com/cdn-cgi/trace").await {
        Some(loc) => Some(loc),
        None => get_trace_location(client, "https://chat.openai.com/cdn-cgi/trace").await,
    }
    .map(|loc| loc.trim().to_ascii_uppercase())
    .filter(|loc| !loc.is_empty());

    let region = trace_code.as_deref().map(UnlockItem::region_label);

    let compliance_body = get_text(client, "https://api.openai.com/compliance/cookie_requirements").await;
    let status = classify_chatgpt(compliance_body.as_deref(), trace_code.as_deref());

    UnlockItem::checked(CHATGPT_NAME, status, region)
}

pub(crate) fn classify_chatgpt(compliance_body: Option<&str>, trace_code: Option<&str>) -> &'static str {
    let is_blocked_region = trace_code.is_some_and(|code| BLOCKED_CODES.contains(&code));

    if let Some(body) = compliance_body {
        if body.to_ascii_lowercase().contains("unsupported_country") || is_blocked_region {
            return "Unsupported Country/Region";
        }
        return "Yes";
    }

    if trace_code.is_some() {
        if is_blocked_region {
            "Unsupported Country/Region"
        } else {
            "Yes"
        }
    } else {
        "Failed"
    }
}
