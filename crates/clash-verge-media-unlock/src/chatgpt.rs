use reqwest::Client;

use crate::utils::{STATUS_FAILED_TLS, get_text_checked, get_trace_location_checked};

use super::UnlockItem;

pub(crate) const CHATGPT_NAME: &str = "ChatGPT";
const BLOCKED_CODES: &[&str] = &["AF", "BY", "CN", "CU", "HK", "IR", "KP", "MO", "RU", "SY", "VE"];

pub(super) async fn check_chatgpt(client: &Client) -> UnlockItem {
    let mut tls_failed = false;
    let trace_code = match get_trace_location_checked(client, "https://chatgpt.com/cdn-cgi/trace").await {
        Ok(Some(loc)) => Some(loc),
        Ok(None) => None,
        Err(status) => {
            if status == STATUS_FAILED_TLS {
                tls_failed = true;
            }
            match get_trace_location_checked(client, "https://chat.openai.com/cdn-cgi/trace").await {
                Ok(loc) => loc,
                Err(fallback_status) => {
                    if fallback_status == STATUS_FAILED_TLS {
                        tls_failed = true;
                    }
                    None
                }
            }
        }
    }
    .map(|loc| loc.trim().to_ascii_uppercase())
    .filter(|loc| !loc.is_empty());

    let region = trace_code.as_deref().map(UnlockItem::region_label);

    let compliance_body = match get_text_checked(client, "https://api.openai.com/compliance/cookie_requirements").await
    {
        Ok(body) => Some(body),
        Err(status) => {
            if status == STATUS_FAILED_TLS {
                return UnlockItem::checked(CHATGPT_NAME, STATUS_FAILED_TLS, region);
            }
            None
        }
    };

    if compliance_body.is_none() && trace_code.is_none() && tls_failed {
        return UnlockItem::checked(CHATGPT_NAME, STATUS_FAILED_TLS, None);
    }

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
