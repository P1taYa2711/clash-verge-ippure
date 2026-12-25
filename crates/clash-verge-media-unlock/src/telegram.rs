use reqwest::{Client, StatusCode};

use crate::utils::{classify_request_error, classify_restricted_status};

use super::UnlockItem;

pub(crate) const TELEGRAM_NAME: &str = "Telegram";
const TELEGRAM_URLS: [&str; 2] = ["https://web.telegram.org/", "https://telegram.org/"];

pub(super) async fn check_telegram(client: &Client) -> UnlockItem {
    let mut last_status = "Failed";

    for url in TELEGRAM_URLS {
        let response = match client.get(url).send().await {
            Ok(response) => response,
            Err(error) => {
                last_status = classify_request_error(&error, last_status);
                continue;
            }
        };

        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        let classified = classify_response(status, &body);
        if classified == "Yes" || classified == "No" {
            return UnlockItem::checked(TELEGRAM_NAME, classified, None);
        }
        last_status = classified;
    }

    UnlockItem::checked(TELEGRAM_NAME, last_status, None)
}

pub(crate) fn classify_response(status: StatusCode, body: &str) -> &'static str {
    if let Some(restricted) = classify_restricted_status(status) {
        return restricted;
    }

    let lower = body.to_ascii_lowercase();
    if lower.contains("telegram") || !body.trim().is_empty() {
        "Yes"
    } else {
        "Failed"
    }
}
