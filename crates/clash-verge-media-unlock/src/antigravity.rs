use reqwest::{Client, StatusCode};

use crate::utils::{classify_request_error, classify_restricted_status};

use super::UnlockItem;

pub(crate) const ANTIGRAVITY_NAME: &str = "Antigravity";
const ANTIGRAVITY_URL: &str = "https://antigravity.google/";

pub(super) async fn check_antigravity(client: &Client) -> UnlockItem {
    let response = match client.get(ANTIGRAVITY_URL).send().await {
        Ok(response) => response,
        Err(error) => return UnlockItem::checked(ANTIGRAVITY_NAME, classify_request_error(&error, "Failed"), None),
    };

    let status = response.status();
    let body = response.text().await.unwrap_or_default();

    UnlockItem::checked(ANTIGRAVITY_NAME, classify_response(status, &body), None)
}

pub(crate) fn classify_response(status: StatusCode, body: &str) -> &'static str {
    let lower = body.to_ascii_lowercase();
    if [
        "not available in your country",
        "not available in your region",
        "not supported in your country",
        "not currently available in your location",
        "account is not eligible for antigravity",
    ]
    .iter()
    .any(|marker| lower.contains(marker))
    {
        return "No";
    }

    if let Some(restricted) = classify_restricted_status(status) {
        return restricted;
    }

    "Yes"
}
