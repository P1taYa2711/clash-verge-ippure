use reqwest::{Client, StatusCode};

use crate::utils::classify_request_error;

use super::UnlockItem;

pub(crate) const GEMINI_NAME: &str = "Gemini";
const BLOCKED_CODES: [&str; 9] = ["CHN", "RUS", "BLR", "CUB", "IRN", "PRK", "SYR", "HKG", "MAC"];
const REGION_MARKER: &str = ",2,1,200,\"";

pub(super) async fn check_gemini(client: &Client) -> UnlockItem {
    let response = match client.get("https://gemini.google.com").send().await {
        Ok(response) => response,
        Err(error) => return UnlockItem::checked(GEMINI_NAME, classify_request_error(&error, "Failed"), None),
    };

    let status = response.status();
    let Ok(body) = response.text().await else {
        return UnlockItem::checked(GEMINI_NAME, "Failed", None);
    };

    if let Some(code) = extract_region_code(&body) {
        return UnlockItem::checked_region(
            GEMINI_NAME,
            if BLOCKED_CODES.contains(&code) { "No" } else { "Yes" },
            code,
        );
    }

    UnlockItem::checked(GEMINI_NAME, classify_fallback(status, &body), None)
}

fn extract_region_code(body: &str) -> Option<&str> {
    body.split_once(REGION_MARKER)
        .and_then(|(_, rest)| rest.get(..3))
        .filter(|code| code.bytes().all(|c| c.is_ascii_uppercase()))
}

fn classify_fallback(status: StatusCode, body: &str) -> &'static str {
    let lower = body.to_ascii_lowercase();
    if matches!(
        status,
        StatusCode::FORBIDDEN | StatusCode::UNAVAILABLE_FOR_LEGAL_REASONS
    ) || [
        "gemini isn't currently supported in your country",
        "not available in your country",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
    {
        return "No";
    }

    if status.is_success() && lower.contains("gemini") {
        "Yes"
    } else {
        "Failed"
    }
}
